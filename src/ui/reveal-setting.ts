import type { Setting } from './sound-search';

// Search the mounted pane only. Several other panes remain mounted but inert.
// Never activate a control just to navigate to it (presets can replace settings).
function controlName(element: HTMLElement) {
  const name = element.getAttribute('aria-label');
  if (name) return name;
  if (element instanceof HTMLButtonElement) return element.textContent?.trim() ?? '';
  const label = element.closest('label');
  if (!label) return '';
  // Exclude select options, help paragraphs and dynamic readouts.
  return Array.from(label.childNodes)
    .filter(node => node.nodeType === Node.TEXT_NODE)
    .map(node => node.textContent?.trim()).filter(Boolean).join(' ');
}

export function locateControl(root: HTMLElement, item: Setting) {
  if (item.summary) return { field: root.querySelector<HTMLElement>(item.summary), hint: undefined };
  const controls = Array.from(root.querySelectorAll<HTMLElement>(
    'input:not([hidden]), select, button:not(.knob-value)'
  ));
  const target = item.target ?? item.label;
  const field = controls.find(element => controlName(element) === target);
  if (item.requires && (!field || field.matches(':disabled'))) {
    const parent = controls.find(element => controlName(element) === item.requires);
    if (parent && (!field || !parent.matches(':disabled'))) return { field: parent, hint: item.hint };
  }
  return { field, hint: undefined };
}

export function revealSetting(root: HTMLElement, item: Setting) {
  const { field, hint } = locateControl(root, item);
  if (!field) return item.hint ?? 'This setting is unavailable with the current options.';

  for (let parent = field.parentElement; parent && parent !== root; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  const box = field.closest<HTMLElement>('.hardware-knob, label') ?? field;
  box.scrollIntoView({ block: 'center', inline: 'nearest' });
  field.focus({ preventScroll: true });
  const marked = box.animate([
    { outline: '2px solid #8ad5e9', outlineOffset: '2px', backgroundColor: '#7dc9e322', offset: 0 },
    { outline: '2px solid #8ad5e9', outlineOffset: '2px', backgroundColor: '#7dc9e322', offset: .62 },
    { outline: '2px solid transparent', outlineOffset: '2px' }
  ], 2400);
  marked.id = 'soundboard-setting';
  return hint;
}
