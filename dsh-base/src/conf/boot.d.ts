import type { Context } from '@deepseek-ai/cordis';
import type z from '@deepseek-ai/schemastery';
export interface BootOptions<T> {
    rowKey: string;
    rowSchema: z<any, T>;
    dataHome: string;
}
export declare function confFilePath(dataHome: string): string;
export declare function bootConf<T>(ctx: Context, cordisConfig: T | undefined, options: BootOptions<T>): T;
