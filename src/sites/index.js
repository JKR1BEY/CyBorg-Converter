'use strict';

/**
 * أي جلسة لأي رابط. المواقع الخمسة الأساسية (YouTube و X و Instagram و TikTok و Facebook) على DownloadSession
 * نفسها بلا أي تعديل، وباقي المواقع على SiteSession. test/corefive.test.js بيحرس هالفصل.
 */

const { DownloadSession } = require('../download');
const instagram = require('./instagram');
const { isCore, openLink } = require('./links');
const { SiteSession } = require('./session');

const sessionClass = (url) => (isCore(url) ? DownloadSession : SiteSession);

module.exports = { isCore, openLink, sessionClass, instagram };
