// Cancel only the external preview that owns the matching host request ID.
export function createCadAutomationSession({
  dispatch,
  cancel,
  discard = () => {},
  failedPreview = () => {},
  completedPreview = () => {},
  onStart = () => {},
}) {
  let active = null;
  const aborted = () =>
    Object.assign(Error('CAD-Anfrage vom aufrufenden Programm abgebrochen.'), { name: 'AbortError', code: 'ABORTED' });
  return {
    async run(method, args, id) {
      const task = {
        id,
        method,
        abort: new AbortController(),
        cancelled: false,
        cancellable:
          ['execute', 'preview', 'analysis', 'motion', 'export'].includes(method) ||
          (method === 'motion_program' && ['play', 'check'].includes(args?.action)) ||
          (method === 'screenshot' && !!args?.previewId),
      };
      active = task;
      try {
        onStart(method, id);
        const result = await dispatch(method, args, task.abort.signal);
        if (method === 'execute' && result?.applied) return result;
        if (!task.cancelled && method === 'preview' && result?.previewId) await completedPreview(result, id);
        if (task.cancelled) {
          if (method === 'preview' && result?.previewId) discard(result.previewId);
          throw aborted();
        }
        return result;
      } catch (error) {
        if (method === 'preview') failedPreview(id);
        throw error;
      } finally {
        if (active === task) active = null;
      }
    },
    previewRequestId: () => (active?.method === 'preview' ? active.id : null),
    currentRequestId: () => active?.id ?? null,
    applyRequestId: () => (active?.method === 'apply' || active?.method === 'execute' ? active.id : null),
    cancel(id) {
      if (!active || active.id !== id || !active.cancellable || active.cancelled) return false;
      active.cancelled = true;
      active.abort.abort(aborted());
      cancel(active.method);
      return true;
    },
  };
}
