export function mountClaudeCodeSettings({ root, language, onCheck }) {
  const say = (de, en) => (language() === 'en' ? en : de);
  const card = document.createElement('section');
  card.id = 'ai-claude-code-settings';
  card.className = 'chatgpt-settings';
  card.hidden = true;
  card.innerHTML = `
    <h3>Claude Code · Pro</h3>
    <p class="small-note">${say(
      'Installiere Claude Code und führe im Terminal <code>claude auth login</code> aus. Wähle dein Claude-Pro-Konto und danach im Chat die Modellversion. Fable erfordert kostenpflichtiges Guthaben und ist gesperrt. Beim Senden verarbeitet Anthropic deinen Auftrag und die übermittelten Modellinformationen.',
      'Install Claude Code and run <code>claude auth login</code> in a terminal. Select your Claude Pro account and choose the model version in chat. Fable requires paid credits and is disabled. When you send a request, Anthropic processes your prompt and the supplied model information.',
    )}</p>
    <button id="ai-claude-code-check" type="button">${say('Anmeldung prüfen', 'Check sign-in')}</button>
    <p id="ai-claude-code-status" role="status"></p>`;
  root.prepend(card);
  const status = card.querySelector('#ai-claude-code-status');
  const check = card.querySelector('#ai-claude-code-check');
  check.onclick = async () => {
    check.disabled = true;
    status.textContent = say('Anmeldung wird geprüft …', 'Checking sign-in …');
    try {
      await onCheck();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      check.disabled = false;
    }
  };
  return {
    refresh(settings) {
      card.hidden = settings.authMode !== 'claude-code';
      if (card.hidden) return;
      status.textContent = settings.claudeCode?.connected
        ? say('Bei Claude Code angemeldet.', 'Signed in to Claude Code.')
        : settings.claudeCode?.error || say('Noch nicht angemeldet.', 'Not signed in yet.');
    },
  };
}
