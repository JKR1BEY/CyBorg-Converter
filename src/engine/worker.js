'use strict';

/* محرّك التحويل بعملية لحاله (utilityProcess): الشغل التقيل ما بيجمّد الدولاب والواجهة، وذاكرته بترجع للجهاز لما يسكّر.
   الطرف التاني: host.js */

const { setLogSink } = require('../paths');
const { onChild } = require('./children');
const { convert } = require('./index');
const { pdfPageCount } = require('./pdf');
const fs = require('fs/promises');

const PROGRESS_MS = 40;
const port = process.parentPort;
const send = (message) => port.postMessage(message);
const jobs = new Map(); // id → AbortController
const prints = new Map(); // id → { resolve, reject }
let printId = 0;

setLogSink((info) => send({ type: 'log', info }));
onChild((pid, running) => send({ type: 'child', pid, running }));

/** الخطأ بيخسر حقوله الإضافية لما ينبعت، فمنبعتها لحالها */
function packError(err) {
  const e = err instanceof Error ? err : new Error(String(err));
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const cause = e.cause && { ...plain(e.cause), message: String(e.cause.message || e.cause) };
  return { message: e.message, name: e.name, stack: e.stack, props: plain({ ...e, cause: undefined }), cause };
}

/** أرشيف فيه آلاف الملفات بيبعت آلاف التحديثات: منبعت آخر وحدة كل شوي */
function progressSender(id) {
  let sentAt = 0;
  let timer = null;
  let latest = null;
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (latest) send({ type: 'progress', id, progress: latest });
    latest = null;
    sentAt = Date.now();
  };
  const push = (progress) => {
    latest = progress;
    if (Date.now() - sentAt >= PROGRESS_MS) flush();
    else if (!timer) timer = setTimeout(flush, PROGRESS_MS);
  };
  return { push, flush };
}

async function runConvert(id, { files, targetId, options }) {
  const abort = new AbortController();
  jobs.set(id, abort);
  const progress = progressSender(id);
  try {
    return await convert(files, targetId, {
      ...options,
      signal: abort.signal,
      onProgress: progress.push,
      // الطباعة بدها نافذة Chromium، فبتصير بالعملية الرئيسية
      htmlToPdf: async (html, temp) => {
        const tempDir = await temp.getTempDir();
        const data = await new Promise((resolve, reject) => {
          printId += 1;
          prints.set(printId, { resolve, reject });
          send({ type: 'print', id: printId, html, tempDir });
        });
        return Buffer.from(data);
      },
    });
  } finally {
    progress.flush();
    jobs.delete(id);
  }
}

const WORK = {
  convert: runConvert,
  pages: async (_id, { file }) => pdfPageCount(await fs.readFile(file)),
};

port.on('message', ({ data }) => {
  if (data.type === 'abort') {
    const job = jobs.get(data.id);
    if (job) job.abort();
  } else if (data.type === 'printed') {
    const print = prints.get(data.id);
    prints.delete(data.id);
    if (data.error) print.reject(new Error(data.error));
    else print.resolve(data.pdf);
  } else {
    WORK[data.type](data.id, data).then(
      (result) => send({ type: 'done', id: data.id, result }),
      (err) => send({ type: 'failed', id: data.id, error: packError(err) })
    );
  }
});
