import type { Context } from '@deepseek-ai/cordis';
import type z from '@deepseek-ai/schemastery';
type Schema = z<any, any>;
export declare class ConfWatch {
    private readonly ctx;
    private readonly log;
    private readonly confPath;
    private readonly sections;
    private disposeWatcher;
    private readonly warned;
    constructor(ctx: Context, options: {
        confPath: string;
    });
    register(key: string, schema: Schema | undefined, refOrValue: unknown): void;
    start(): void;
    stop(): void;
    refresh(): void;
    private applySection;
}
export {};
