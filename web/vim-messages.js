import { ViewPlugin } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';

// Vim appends a regex dialect hint even to successful substitutions. Keep the
// result and the configured regex syntax intact. Install after vim().
export const vimSearchMessages = ViewPlugin.define((view) => {
  const cm = getCM(view);
  const notify = cm.openNotification;
  cm.openNotification = function (template, options) {
    if (template?.classList?.contains('cm-vim-message')) {
      const text = template.textContent;
      const result = text.replace(/ \(set nopcre to use Vim regexps\)$/i, '');
      if (result !== text) template.textContent = result;
    }
    return notify.call(this, template, options);
  };
  return { destroy() { cm.openNotification = notify; } };
});
