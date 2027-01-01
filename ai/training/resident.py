"""One local inference process per lab. The parent owns its stdin pipe."""

import json
import os
import queue
import re
import sys
import threading
import time
from types import SimpleNamespace


def connect():
    commands = queue.Queue()

    def listen():
        # A closed pipe also covers a crashed Electron process. This worker
        # only owns volatile inference state and never writes a checkpoint.
        try:
            for line in sys.stdin.buffer:
                commands.put(line)
        finally:
            os._exit(0)

    threading.Thread(target=listen, daemon=True).start()
    return commands


def load_adapter(folder, pin=True):
    from safetensors.torch import load_file

    # Copy out of the memory mapping. Pinned pages are available for DMA and
    # will never be faulted back in from the adapter file during a switch.
    return {
        k: v.pin_memory() if pin else v.clone()
        for k, v in load_file(
            folder / "adapter_model.safetensors", device="cpu"
        ).items()
    }


def validate(config):
    if (
        config["peft_type"] != "LORA"
        or config["task_type"] != "CAUSAL_LM"
        or config["r"] != 16
        or config["lora_alpha"] != 32
        or config["bias"] != "none"
        or set(config["target_modules"]) != {"q_proj", "k_proj", "v_proj", "o_proj"}
        or any(
            config.get(k)
            for k in (
                "use_dora",
                "use_rslora",
                "rank_pattern",
                "alpha_pattern",
                "modules_to_save",
                "lora_bias",
                "fan_in_fan_out",
                "layers_to_transform",
                "layer_replication",
                "target_parameters",
                "alora_invocation_tokens",
            )
        )
    ):
        raise ValueError("Unpassende Adapter-Konfiguration.")


def check_layout(src, dst):
    if (
        src.keys() != dst.keys()
        or not src
        or any(
            t.shape != dst[k].shape or t.dtype != dst[k].dtype for k, t in src.items()
        )
    ):
        raise ValueError("Modulgewichte passen nicht zum Grundmodell.")


class Session:
    def __init__(self, rt):
        self.rt = rt
        self.cuda = rt.DEVICE == "cuda"
        self.sync = rt.torch.cuda.synchronize if self.cuda else lambda: None
        self.torch = rt.torch
        self.tok = rt.AutoTokenizer.from_pretrained(rt.base, local_files_only=True)
        self.net = (
            rt.AutoModelForCausalLM.from_pretrained(
                rt.base,
                local_files_only=True,
                dtype=rt.torch.bfloat16 if self.cuda else rt.torch.float32,
                use_safetensors=True,
            )
            .to(rt.DEVICE)
            .eval()
        )
        self.sync()
        self.base_bytes = self.torch.cuda.memory_allocated() if self.cuda else sum(p.numel()*p.element_size() for p in self.net.parameters())
        self.gpu = self.torch.cuda.get_device_name() if self.cuda else "CPU"
        self.ram = {}
        self.slot = {}
        self.keys = {}
        self.current = None
        self.reads = 0
        self.transfers = 0
        self.switch_ms = None

    def prepare(self, plan):
        stack = plan.get("stack")
        keys = (
            {"core": stack["core"], **stack["active"]}
            if stack
            else {}
            if plan["parent"] == "base"
            else {"core": plan["parent"]}
        )
        if keys == self.keys:
            return
        if not all(
            re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", key)
            for key in keys.values()
        ):
            raise ValueError("Unbekannte Modul-ID.")
        cache = {}
        for name, key in keys.items():
            if key in self.ram:
                cache[key] = self.ram[key]
                continue
            folder = self.rt.adapter_path(self.rt.run, key)
            try:
                validate(self.rt.read(folder / "adapter_config.json"))
                weights = load_adapter(folder, self.cuda)
                if self.slot or cache:
                    check_layout(weights, self.slot or next(iter(cache.values())))
                if not weights or not all(
                    (not self.cuda or t.is_pinned()) and t.device.type == "cpu" for t in weights.values()
                ):
                    raise ValueError("RAM nicht verfügbar.")
            except Exception as exc:
                raise RuntimeError(
                    f"Modul {name} ({key[:6]}) konnte nicht geladen werden: {exc}"
                ) from exc
            cache[key] = weights
            self.reads += 1
        if self.current and self.current not in cache:
            with self.torch.no_grad():
                for tensor in self.slot.values():
                    tensor.zero_()
            self.sync()
            self.current = None
            self.switch_ms = None
        self.ram = cache
        self.keys = keys

    def create_slot(self):
        from peft import get_peft_model_state_dict

        config = self.rt.LoraConfig(
            r=16,
            lora_alpha=32,
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj"],
            lora_dropout=0,
            bias="none",
            task_type="CAUSAL_LM",
            inference_mode=True,
        )
        self.net = self.rt.get_peft_model(self.net, config).eval()
        # PEFT exports canonical keys for the sole adapter, without its internal name.
        self.slot = get_peft_model_state_dict(self.net, save_embedding_layers=False)
        addresses = {
            t.data_ptr() for k, t in self.net.named_parameters() if "lora_" in k
        }
        if (
            len(addresses) != len(self.slot)
            or not addresses
            or any(
                t.device.type != self.rt.DEVICE or t.data_ptr() not in addresses
                for t in self.slot.values()
            )
        ):
            raise RuntimeError(
                "Kein eindeutig zugeordneter Modellspeicher für das Fachmodul."
            )
        self.sync()

    def activate(self, key):
        if self.current == key:
            return self.net
        if not self.slot:
            self.create_slot()
        weights = self.ram[key]
        check_layout(weights, self.slot)
        start = time.perf_counter()
        self.current = None
        with self.torch.no_grad():
            for k, t in self.slot.items():
                t.copy_(weights[k], non_blocking=self.cuda)
        self.sync()
        self.switch_ms = round((time.perf_counter() - start) * 1000, 3)
        self.transfers += 1
        self.current = key
        return self.net

    def answer(self, plan):
        from module_runner import ask

        events = []
        rt = SimpleNamespace(
            generate=self.rt.generate,
            parse=self.rt.parse,
            emit=lambda **ev: events.append(ev),
        )
        if plan.get("stack"):
            ask(rt, self.tok, self.activate, SimpleNamespace(**plan))
        else:
            if self.keys:
                self.activate(self.keys["core"])
            with (
                self.net.disable_adapter()
                if not self.keys and self.slot
                else self.torch.no_grad()
            ):
                rt.emit(
                    phase="answer",
                    answer=rt.generate(self.net, self.tok, [plan["text"]])[0],
                )
        if len(events) != 1 or events[0].get("phase") != "answer":
            raise RuntimeError("Keine eindeutige Modellantwort.")
        return events[0]

    def status(self):
        return {
            "pid": os.getpid(),
            "gpu": self.gpu,
            "count": len(self.ram),
            "reads": self.reads,
            "ramBytes": sum(
                t.numel() * t.element_size()
                for group in self.ram.values()
                for t in group.values()
            ),
            "baseBytes": self.base_bytes,
            "gpuBytes": self.torch.cuda.memory_allocated() if self.cuda else 0,
            "slotBytes": sum(t.numel() * t.element_size() for t in self.slot.values()),
            "active": next(
                (k for k, v in self.keys.items() if v == self.current), None
            ),
            "transfers": self.transfers,
            "switchMs": self.switch_ms,
        }


def serve(rt, commands):
    if rt.DEVICE not in ("cuda", "cpu"):
        raise RuntimeError("CUDA mit BF16-Unterstützung erforderlich.")
    session = None
    while True:
        request = json.loads(commands.get())
        try:
            if session is None:
                session = Session(rt)
            plan = request["plan"]
            session.prepare(plan)
            answer = session.answer(plan) if "text" in plan else None
            rt.emit(request=request["id"], status=session.status(), answer=answer)
        except (RuntimeError, ValueError, OSError, TypeError, KeyError) as exc:
            rt.emit(request=request["id"], error=str(exc)[:600], retryCPU=rt.CUDA and rt.cuda_failure(exc))
            return
