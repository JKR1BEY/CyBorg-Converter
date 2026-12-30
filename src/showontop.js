'use strict';

/** البرنامج شغّال بالخلفية، فنافذته ممكن تفتح ورا غيرها. منرفعها لفوق لحظة، وبعدها بترجع نافذة عادية */
function showOnTop(win) {
  win.show();
  win.setAlwaysOnTop(true);
  win.setAlwaysOnTop(false);
  win.focus();
}

module.exports = { showOnTop };
