/** 工作台首屏模型（P1 T1.8）：服务在渲染时注入版本/端口/数据目录。 */
export interface UiModel {
  version: string;
  port: number;
  pid: number;
  schemaVersion: number;
  home: string;
}

/** 注入到内联脚本的 boot JSON；`<` 转义避免提前闭合 script。 */
export function bootJson(model: UiModel): string {
  return JSON.stringify({
    version: model.version,
    port: model.port,
    pid: model.pid,
    schemaVersion: model.schemaVersion,
    home: model.home,
  }).replaceAll('<', '\\u003c');
}
