'use strict';

/**
 * روابط Spotify. الأغاني والألبومات والقوائم محمية وما منحمّلها.
 * البودكاست: من Spotify مناخد اسم البرنامج والحلقة والمدة بس (صفحة التضمين العامة)، والملف نفسه بينزل من
 * RSS اللي صاحب البرنامج ناشره للكل، بعد ما يطابق العنوان والمدة.
 */

const { DownloadError } = require('../dlerrors');
const { plain, readFeed } = require('./feed');

const DIRECTORY = 'https://itunes.apple.com/search';
const MAX_FEED = 40 * 1024 * 1024;
const MAX_FEEDS = 4;
const LIST_LIMIT = 200;

const TEXT = {
  music: 'أغاني Spotify محمية ولا يمكن تحميلها',
  only: 'هذه الحلقة متاحة على Spotify فقط',
};

/** @returns {{ type: string, id: string, open: string } | null} null = مش رابط Spotify */
function parseLink(url) {
  let u;
  try {
    u = new URL(url);
  } catch (_) {
    return null;
  }
  if (!/^(?:open|play)\.spotify\.com$/i.test(u.hostname)) return null;
  const m = /^\/(?:intl-[\w-]+\/)?(?:embed(?:-podcast)?\/)?(?:user\/[^/]+\/)?(\w+)\/([A-Za-z0-9]{22})(?:\/|$)/.exec(u.pathname);
  if (!m) return { type: '', id: '', open: 'https://open.spotify.com/' };
  return { type: m[1].toLowerCase(), id: m[2], open: `https://open.spotify.com/${m[1].toLowerCase()}/${m[2]}` };
}

const refuse = (code, open, detail = '') => new DownloadError(code === 'music' ? 'spotify-music' : 'spotify-only', { message: TEXT[code], open, detail });

/** اسم الحلقة والبرنامج والمدة من صفحة التضمين العامة. رابط برنامج بيرجّع آخر حلقة فيه */
async function episodeInfo({ type, id, open }, get) {
  const page = await get(`https://open.spotify.com/embed/${type}/${id}`, { maxBytes: 3 * 1024 * 1024 });
  if (page.status === 404) throw new DownloadError('removed');
  const json = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(page.body.toString('utf8'));
  let entity = null;
  try {
    entity = JSON.parse(json[1]).props.pageProps.state.data.entity;
  } catch (_) {
    /* الصفحة تغيّرت أو الحلقة انحذفت */
  }
  if (!entity || entity.type !== 'episode' || entity.isAudiobook) throw refuse('only', open, `embed ${page.status} ${entity ? entity.type : 'no data'}`);
  const art = (entity.relatedEntityCoverArt || []).filter((a) => a && /^https:/.test(a.url || ''));
  return {
    title: String(entity.title || entity.name || ''),
    show: String(entity.subtitle || ''),
    duration: Math.round(Number(entity.duration) / 1000) || 0,
    thumbnail: art.length ? art[0].url : '',
  };
}

/** عناوين RSS للبرامج اللي اسمها مطابق، من دليل Apple Podcasts العام. بينبعت اسم البرنامج بس */
async function feedsOf(show, get) {
  const wanted = plain(show);
  if (!wanted) return [];
  const search = async (country) => {
    const res = await get(`${DIRECTORY}?${new URLSearchParams({ media: 'podcast', entity: 'podcast', limit: '25', country, term: show })}`, { maxBytes: 2 * 1024 * 1024 });
    const { results = [] } = JSON.parse(res.body.toString('utf8') || '{}');
    return results.filter((r) => plain(r.collectionName) === wanted && /^https?:\/\//i.test(r.feedUrl || '')).map((r) => r.feedUrl);
  };
  // برامج عربية كتير مش بالمتجر الأمريكي
  for (const country of ['US', 'SA', 'EG']) {
    const feeds = await search(country).catch((err) => {
      if (err.cancelled) throw err;
      return [];
    });
    if (feeds.length) return [...new Set(feeds)].slice(0, MAX_FEEDS);
  }
  return [];
}

function entryOf({ title, duration, url, type }, { show, thumbnail }) {
  const video = type.startsWith('video/');
  const ext = (/\.(mp3|m4a|aac|ogg|opus|wav|mp4|m4v|mov)$/i.exec(new URL(url).pathname) || [])[1];
  return {
    _type: 'video', id: 'episode', title, duration, thumbnail, series: show,
    extractor: 'podcast', extractor_key: 'PodcastFeed',
    formats: [{ format_id: '0', url, ext: ext ? ext.toLowerCase() : video ? 'mp4' : 'mp3', ...(video ? {} : { vcodec: 'none' }) }],
  };
}

/**
 * @param {{ type, id, open }} link من parseLink
 * @param {(url: string, options?: object) => Promise<{ status, body }>} get عبر وسيط الفحص
 * @returns {Promise<object>} متل نتيجة yt-dlp: حلقة، أو قائمة حلقات البرنامج
 */
async function findPodcast(link, get) {
  if (link.type !== 'episode' && link.type !== 'show') throw refuse('music', link.open, link.type);
  const wanted = await episodeInfo(link, get);
  const isShow = link.type === 'show';
  const feeds = await feedsOf(wanted.show, get);
  for (const url of feeds) {
    try {
      const res = await get(url, { maxBytes: MAX_FEED, timeoutMs: 30000 });
      const feed = await readFeed(res.body, wanted, isShow ? LIST_LIMIT : 0);
      if (!feed.match) continue;
      if (!isShow) return entryOf({ ...feed.match, title: wanted.title }, wanted);
      return {
        _type: 'playlist', title: wanted.show, extractor_key: 'PodcastFeed', playlist_count: feed.total,
        entries: feed.episodes.map((e) => entryOf(e, wanted)),
      };
    } catch (err) {
      if (err.cancelled) throw err; // غيره: feed معطّل، منجرّب اللي بعده
    }
  }
  throw refuse('only', link.open, `feeds ${feeds.length}`);
}

module.exports = { findPodcast, parseLink };
