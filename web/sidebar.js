// The sidebar switcher: Files, Outline, Backlinks or Link Health. The choice is
// remembered on this device; showing a panel lets its background refresh run.
export function createSidebar({ document, storage, fileTree, setPressed, backlinks, linkHealth }) {
  const byId = (id) => document.getElementById(id);
  // Sidebar selection is remembered on this device.
  function show(view, { focus = false } = {}) {
    if (!['files', 'outline', 'backlinks', 'link-health'].includes(view)) view = 'outline';
    for (const [name, tab, panel, item] of [['files', 'sidebar-files', 'files-panel', 'view-files'], ['outline', 'sidebar-outline', 'outline-panel', 'view-outline'], ['backlinks', 'sidebar-backlinks', 'backlinks-panel', 'view-backlinks'], ['link-health', 'sidebar-link-health', 'link-health-panel', 'view-link-health']]) {
      const shown = name === view;
      byId(tab).setAttribute('aria-selected', String(shown));
      byId(tab).tabIndex = shown ? 0 : -1;
      byId(panel).hidden = !shown;
      setPressed(byId(item), shown);
    }
    try {
      storage?.setItem('textgate.sidebar.v2', view);
      // Older builds only understand Files/Outline; keep their fallback usable.
      storage?.setItem('textgate.sidebar', ['backlinks', 'link-health'].includes(view) ? 'outline' : view);
    } catch { /* keep it for this session */ }
    backlinks()?.invalidate();
    linkHealth()?.invalidate();
    if (focus) focusPanel();
  }
  const current = () => ['files', 'outline', 'backlinks', 'link-health'].find((name) => byId(`sidebar-${name}`).getAttribute('aria-selected') === 'true') ?? 'outline';
  function focusPanel() {
    if (current() === 'outline') (byId('outline').querySelector('button') ?? byId('outline')).focus();
    else if (current() === 'backlinks') (byId('backlinks').querySelector('button') ?? byId('backlinks')).focus();
    else if (current() === 'link-health') (byId('link-health').querySelector('button') ?? byId('link-health')).focus();
    else if (fileTree.root) fileTree.focus();
    else byId('open-folder-here').focus();
  }
  byId('view-files').onclick = () => show('files', { focus: true });
  byId('view-outline').onclick = () => show('outline', { focus: true });
  byId('sidebar-files').onclick = () => show('files');
  byId('sidebar-outline').onclick = () => show('outline');
  byId('sidebar-backlinks').onclick = () => show('backlinks');
  byId('view-backlinks').onclick = () => show('backlinks', { focus: true });
  byId('refresh-backlinks').onclick = () => backlinks()?.refresh();
  byId('sidebar-link-health').onclick = () => show('link-health');
  byId('view-link-health').onclick = () => show('link-health', { focus: true });
  byId('refresh-link-health').onclick = () => linkHealth()?.refresh();
  document.querySelector('.sidebar-switch').addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const views = ['files', 'outline', 'backlinks', 'link-health'];
    const next = views[(views.indexOf(current()) + (event.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length];
    show(next);
    byId(`sidebar-${next}`).focus();
  });
  return { show, current, focus: focusPanel };
}
