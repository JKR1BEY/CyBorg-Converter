'use strict';

const fs = require('fs/promises');
const path = require('path');

/** dxcompiler بس لـ WebGPU، والبرنامج ما بيستعمله. الرسم العادي على d3dcompiler_47 */
module.exports = async ({ appOutDir }) => {
  await fs.rm(path.join(appOutDir, 'dxcompiler.dll'), { force: true });
};
