/**
 * 清单入口：构建时读它生成 dist/package.json 的 contributes（设置分区与设置项）。
 * 设置项本身定义在 shared/contracts.ts，这里只负责把它们交出去。
 */

import {contextRadius, mainSection, plugin, sourceFolder} from "./shared/contracts";

export const descriptor = plugin.descriptor([mainSection, sourceFolder, contextRadius]);
