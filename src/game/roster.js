export function suitColor(id) {
  const hue = Array.from(id).reduce((v, c) => (v * 31 + c.charCodeAt(0)) % 360, 0);
  return 'hsl(' + hue + ', 75%, 51%)';
}

// Free4Talk renders names inside its own frame. Match each row to the
// corresponding work suit without accessing profile data.
export function showRoster(app, pause, list) {
  let previous;
  function update() {
    if (pause.state !== 'paused') {
      // Each name is a separate Free4Talk document with its own scripts.
      if (previous !== undefined) list.replaceChildren();
      previous = undefined;
      return;
    }
    const members = app.members;
    const key = JSON.stringify(members.map((p) => [p.id, p.role]));
    if (key === previous) return;
    previous = key;
    list.replaceChildren(
      ...members.map(({ id, role }) => {
        const row = document.createElement('li');
        const name = document.createElement('iframe');
        const tag = document.createElement('span');
        row.style.setProperty('--suit', suitColor(id));
        name.title = 'Free4Talk participant name';
        name.tabIndex = -1;
        name.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        name.src =
          'https://www.free4talk.com/external-app-client.html?' +
          new URLSearchParams({
            type: 'name',
            id,
            color: '#ffffff',
            fontSize: '14px',
            lineHeight: '22px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          });
        tag.textContent = (id === app.me.id ? 'You · ' : '') + (role === 'OWNER' ? 'Owner' : 'Guest');
        row.append(name, tag);
        return row;
      }),
    );
  }
  pause.listen(update);
  app.watch(update);
}
