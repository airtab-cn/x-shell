import type { Terminal } from '@xterm/xterm';

type MacInputCore = {
  _keyDownSeen: boolean;
  _keyPressHandled: boolean;
  _inputEvent(event: InputEvent): boolean;
  _compositionHelper?: {
    isComposing: boolean;
    _isSendingComposition: boolean;
    _handleAnyTextareaChanges(): void;
  };
};

function terminalEdit(before: string, after: string): string {
  if (after.startsWith(before)) return after.slice(before.length);
  const oldChars = [...before];
  const newChars = [...after];
  let common = 0;
  while (common < oldChars.length && oldChars[common] === newChars[common]) common++;
  return '\x7f'.repeat(oldChars.length - common) + newChars.slice(common).join('');
}

export function fixMacTerminalInput(term: Terminal) {
  const core = (term as unknown as { _core?: MacInputCore })._core;
  const composition = core?._compositionHelper;
  const textarea = term.textarea;
  const element = term.element;
  if (!core || !composition || !textarea || !element) return;

  // xterm 6.0.0's deferred keyCode 229 fallback can replay text already sent
  // by WebKit's input event. Consume the actual edit once and use the timer
  // only when the input method does not emit a usable event (xterm.js #6045, #6078).
  const handleInput = core._inputEvent;
  const scheduleOriginal = composition._handleAnyTextareaChanges;
  let pending: { value: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let deadKey = false;
  let deadCommit = '';
  const cancel = () => {
    const value = pending?.value;
    if (pending) clearTimeout(pending.timer);
    pending = undefined;
    return value;
  };
  const flush = () => {
    const before = cancel();
    if (before === undefined || composition.isComposing) return false;
    const data = terminalEdit(before, textarea.value);
    if (data) term.input(data, true);
    return Boolean(data);
  };

  composition._handleAnyTextareaChanges = () => {
    if (term.options.screenReaderMode) {
      scheduleOriginal.call(composition);
      return;
    }
    flush();
    pending = { value: textarea.value, timer: setTimeout(flush, 0) };
  };
  core._inputEvent = event => {
    if (term.options.screenReaderMode || event.isComposing || composition.isComposing || composition._isSendingComposition) {
      return handleInput.call(core, event);
    }
    if (event.inputType === 'insertText' || event.inputType === 'insertReplacementText' || event.inputType === 'deleteContentBackward') {
      if (core._keyPressHandled) {
        cancel();
        return handleInput.call(core, event);
      }
      if (flush()) return true;
    }
    const seen = core._keyDownSeen;
    core._keyDownSeen = false;
    try {
      return handleInput.call(core, event);
    } finally {
      core._keyDownSeen = seen;
    }
  };

  const beforeKey = (event: KeyboardEvent) => {
    if (event.target !== textarea || term.options.screenReaderMode) return;
    if (event.key === 'Dead') deadKey = true;
    else if (!event.isComposing && event.key.length === 1) deadCommit = '';
    if (event.keyCode !== 229 && !event.isComposing) flush();
  };
  const startComposition = () => {
    deadCommit = '';
    flush();
  };
  const endComposition = (event: CompositionEvent) => {
    deadCommit = deadKey && event.data.length === 1 ? event.data : '';
    deadKey = false;
  };
  const beforeKeyPress = (event: KeyboardEvent) => {
    // WebKit can replay the committed dead key in keypress ("'f" with
    // charCode for "'"). Let the following input event deliver "f" (#5894).
    if (event.target !== textarea || term.options.screenReaderMode || !deadCommit) return;
    if (event.key.length === 2 && event.key[0] === deadCommit && event.charCode === deadCommit.charCodeAt(0)) {
      event.stopImmediatePropagation();
    }
    deadCommit = '';
  };
  const clearDeadKey = () => { deadKey = false; deadCommit = ''; };
  element.addEventListener('keydown', beforeKey, true);
  element.addEventListener('keypress', beforeKeyPress, true);
  textarea.addEventListener('compositionstart', startComposition, true);
  textarea.addEventListener('compositionend', endComposition);
  textarea.addEventListener('blur', clearDeadKey);
  return () => {
    cancel();
    element.removeEventListener('keydown', beforeKey, true);
    element.removeEventListener('keypress', beforeKeyPress, true);
    textarea.removeEventListener('compositionstart', startComposition, true);
    textarea.removeEventListener('compositionend', endComposition);
    textarea.removeEventListener('blur', clearDeadKey);
    composition._handleAnyTextareaChanges = scheduleOriginal;
    core._inputEvent = handleInput;
  };
}
