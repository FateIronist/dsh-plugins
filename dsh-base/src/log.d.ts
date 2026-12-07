import { Service, type Context } from '@deepseek-ai/cordis';
import type { Conf } from './conf.ts';
import type { DataHome } from './data-home.ts';
import type { LogConfig, LogLevel, LogOutput } from './schema.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        log: Log;
    }
}
export type { LogConfig, LogLevel, LogOutput };
export interface LogMethods {
    error: (fields: unknown, ...rest: unknown[]) => void;
    warn: (fields: unknown, ...rest: unknown[]) => void;
    info: (fields: unknown, ...rest: unknown[]) => void;
    debug: (fields: unknown, ...rest: unknown[]) => void;
}
export declare function moduleLog(logger: LogMethods, file: string): LogMethods;
export declare class Log extends Service {
    private readonly datahome;
    private readonly conf;
    private writer?;
    constructor(ctx: Context, datahome: DataHome, conf: Conf);
    start(): Promise<void>;
    protected [Service.init](): void;
    stop(): Promise<void>;
    private exportMessage;
}
export declare function matchesPath(name: string, path: string): boolean;
export declare function parseSize(value: string | number): number;
export declare function parseDuration(value: string | number): number;
export declare function sanitize(value: unknown, depth?: number, seen?: WeakSet<object>): unknown;
