// 按系统选实现。三套实现对外的接口一样，见 linux.js 开头的说明。
// SWITCHER_PLATFORM 只给测试用（例如在 Linux 上测 Mac 的解析代码）
const name = process.env.SWITCHER_PLATFORM || process.platform;
const impl = { linux: './linux', darwin: './darwin', win32: './win32' }[name];
if (!impl) throw new Error(require('../i18n').tr('不支持这个系统：{name}', { name }));
exports.createPlatform = (ctx) => require(impl).createPlatform(ctx);
