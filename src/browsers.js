'use strict';

/**
 * المتصفحات الموجودة على الجهاز، لخيار «فيديوهات بدها تسجيل دخول».
 * منشوف بس إذا مجلد المتصفح موجود. الـ cookies بيقراها yt-dlp لحاله وقت التنزيل، وما منلمسها ولا منحفظها.
 */

const fs = require('fs');
const path = require('path');

const PROFILES = {
  firefox: { label: 'Firefox', roaming: ['Mozilla/Firefox/Profiles'], local: ['Packages/Mozilla.Firefox_n80bbvh6b1yt2/LocalCache/Roaming/Mozilla/Firefox/Profiles'] },
  chrome: { label: 'Chrome', local: ['Google/Chrome/User Data'] },
  edge: { label: 'Edge', local: ['Microsoft/Edge/User Data'] },
  brave: { label: 'Brave', local: ['BraveSoftware/Brave-Browser/User Data'] },
  opera: { label: 'Opera', roaming: ['Opera Software/Opera Stable'] },
  vivaldi: { label: 'Vivaldi', local: ['Vivaldi/User Data'] },
};

/** @returns {{ id: string, label: string }[]} */
function installedBrowsers(env = process.env) {
  return Object.entries(PROFILES)
    .filter(([, { roaming = [], local = [] }]) =>
      [...roaming.map((dir) => [env.APPDATA, dir]), ...local.map((dir) => [env.LOCALAPPDATA, dir])].some(
        ([base, dir]) => base && fs.existsSync(path.join(base, dir))
      )
    )
    .map(([id, { label }]) => ({ id, label }));
}

const isBrowser = (id) => Object.hasOwn(PROFILES, id);
const browserLabel = (id) => (isBrowser(id) ? PROFILES[id].label : '');

module.exports = { installedBrowsers, isBrowser, browserLabel };
