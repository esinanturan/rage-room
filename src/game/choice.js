// The trigger retains focus while the list is open. A top-layer list stays
// inside the iframe and isn't clipped by the scrolling pause dialog.
export function choiceIndex(labels, index, key) {
  if (key === 'ArrowDown') return Math.min(labels.length - 1, index + 1);
  if (key === 'ArrowUp') return Math.max(0, index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return labels.length - 1;
  if (key.length !== 1 || key === ' ') return -1;
  return labels.findIndex(label => label.toLowerCase().startsWith(key.toLowerCase()));
}

export function choice(button, name, entries, initial) {
  const list = document.createElement('div');
  list.id = button.id + '-options';
  list.className = 'choice-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', name);
  list.setAttribute('popover', 'manual');
  list.hidden = true;
  button.after(list);
  button.setAttribute('role', 'combobox');
  button.setAttribute('aria-controls', list.id);
  button.setAttribute('aria-expanded', 'false');
  const labels = entries.map(([, label]) => label);
  let active = 0;

  function set(value) {
    const index = entries.findIndex(([id]) => id === value);
    if (index < 0) return;
    button.value = value;
    button.textContent = labels[index];
    button.setAttribute('aria-label', name + ', ' + labels[index]);
    options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    active = index;
  }
  function close() {
    if (list.hidden) return;
    list.hidePopover?.();
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.removeAttribute('aria-activedescendant');
  }
  function commit(i) {
    close();
    if (button.disabled || button.value === entries[i][0]) return;
    set(entries[i][0]);
    button.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const options = labels.map((label, i) => {
    const option = document.createElement('div');
    option.id = list.id + '-' + i;
    option.setAttribute('role', 'option');
    option.textContent = label;
    option.onmousedown = e => e.preventDefault();
    option.onclick = () => commit(i);
    list.append(option);
    return option;
  });
  function highlight(i) {
    active = i;
    options.forEach((option, n) => option.classList.toggle('highlight', n === i));
    button.setAttribute('aria-activedescendant', options[i].id);
    const item = options[i];
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }
  function open() {
    if (button.disabled) return;
    button.focus({ preventScroll: true });
    const rect = button.parentElement.getBoundingClientRect();
    list.hidden = false;
    list.showPopover?.();
    const below = innerHeight - rect.bottom, above = rect.top;
    const up = below < list.scrollHeight + 20 && above > below;
    list.style.maxHeight = Math.max(44, (up ? above : below) - 18) + 'px';
    list.style.top = (up ? above - list.offsetHeight - 7 : rect.bottom + 7) + 'px';
    list.style.left = Math.max(8, Math.min(innerWidth - 8, rect.right) - list.offsetWidth) + 'px';
    button.setAttribute('aria-expanded', 'true');
    highlight(entries.findIndex(([value]) => value === button.value));
  }
  button.onclick = () => list.hidden ? open() : close();
  button.addEventListener('keydown', e => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return;
    if (e.key === 'Tab') return close();
    if (e.key === 'Escape' && list.hidden) return;
    const accept = e.key === 'Enter' || e.key === ' ';
    const index = choiceIndex(labels, list.hidden ? entries.findIndex(([v]) => v === button.value) : active, e.key);
    if (index < 0 && !accept && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') close();
    else if (accept) {
      if (!e.repeat) list.hidden ? open() : commit(active);
    } else {
      if (list.hidden) open();
      highlight(index);
    }
  });
  function outside(e) {
    if (!list.hidden && !button.contains(e.target) && !list.contains(e.target)) close();
  }
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  button.closest('dialog')?.addEventListener('scroll', close);
  button.closest('dialog')?.addEventListener('close', close);
  set(initial);
  return set;
}
