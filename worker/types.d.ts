// ua-parser-js 1.0.x 不自带类型声明，这里只声明 Worker 端用到的字段
declare module "ua-parser-js" {
    export interface UAParserResult {
        browser: { name?: string; version?: string; major?: string };
        os: { name?: string; version?: string };
        device: { model?: string; type?: string; vendor?: string };
        ua: string;
    }
    export default function UAParser(ua?: string): UAParserResult;
}