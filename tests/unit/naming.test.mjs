import { load, check, eq } from '../support/unit.mjs';

const { sanitizeName, shortHash, modFileName, uniqueFileName } = await load('core/naming.ts', 'naming');

eq('非法字符替换', sanitizeName('a/b:c*d?e"f<g>h|i'), 'a_b_c_d_e_f_g_h_i');
eq('控制字符替换', sanitizeName(`a${String.fromCharCode(1)}b`), 'a_b');
eq('行尾点与空格去掉', sanitizeName('  name. . '), 'name');
eq('空名回落 unknown', sanitizeName('   '), 'unknown');

const long = 'x'.repeat(100);
eq('超长截断到 80', [...sanitizeName(long)].length, 80);

eq('哈希收敛到 8 位', shortHash('ABCDEF0123456789'), 'abcdef01');
eq('哈希不足补零', shortHash('abc'), 'abc00000');

eq('没有 boot.json 用哈希名', modFileName(undefined, 'deadbeefcafe'), 'unknown-deadbeef.zip');
eq('正常名加扩展名', modFileName('DoL Hotkeys', 'ff'), 'DoL Hotkeys.zip');
eq('ModPack 容器换扩展名', modFileName('deadwood', 'ff', '.modpack'), 'deadwood.modpack');
eq('读不出名字时也带扩展名', modFileName(undefined, 'deadbeefcafe', '.modpack'), 'unknown-deadbeef.modpack');

const used = new Map();
eq('首次登记', uniqueFileName('A', '1111', used), 'A.zip');
eq('同内容同名复用', uniqueFileName('A', '1111', used), 'A.zip');
eq('同名不同内容加后缀', uniqueFileName('a', '2222', used), 'a~22220000.zip');
eq('大小写视为同名', uniqueFileName('A', '3333', used), 'A~33330000.zip');
const collision = new Map();
eq('后缀碰撞：基础名', uniqueFileName('A', '11111111', collision), 'A.zip');
eq('后缀碰撞：既有后缀名', uniqueFileName('a~abcdef12', '44444444', collision), 'a~abcdef12.zip');
eq('后缀碰撞：延长哈希', uniqueFileName('a', 'abcdef1234567890', collision), 'a~abcdef123.zip');
eq('延长后的名称可复用同内容', uniqueFileName('A', 'abcdef1234567890', collision), 'a~abcdef123.zip');

// 连续碰撞：基础名、已有的 8 位后缀、延长后的 9 位后缀都占着，必须继续延长到唯一
const chain = new Map();
eq('连续碰撞：基础名', uniqueFileName('a', '11111111', chain), 'a.zip');
eq('连续碰撞：占用 8 位后缀', uniqueFileName('a', 'abcdef1200', chain), 'a~abcdef12.zip');
eq('连续碰撞：继续延长到 9 位', uniqueFileName('a', 'abcdef1230', chain), 'a~abcdef123.zip');
eq('连续碰撞：9 位也被占后延长到 10 位', uniqueFileName('a', 'abcdef1239', chain), 'a~abcdef1239.zip');
eq('连续碰撞后同内容仍复用延长名', uniqueFileName('a', 'abcdef1239', chain), 'a~abcdef1239.zip');

const packs = new Map();
eq('ModPack 用 .modpack', uniqueFileName('deadwood', '4444', packs, '.modpack'), 'deadwood.modpack');
eq('同名不同内容的 ModPack 也加后缀', uniqueFileName('deadwood', '5555', packs, '.modpack'), 'deadwood~55550000.modpack');
eq('zip 与 modpack 同名互不干扰', uniqueFileName('deadwood', '6666', packs, '.zip'), 'deadwood.zip');

check('登记表记录两个不同内容', used.size === 3, String(used.size));
