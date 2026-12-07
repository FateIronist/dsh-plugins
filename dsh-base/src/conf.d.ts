import { Service, type Context } from '@deepseek-ai/cordis';
import type z from '@deepseek-ai/schemastery';
import type { DataHome } from './data-home.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        conf: Conf;
    }
}
export declare class Conf extends Service {
    private readonly regs;
    private readonly effs;
    private readonly dataHome;
    private confWatch?;
    private resolveReady;
    private readonly readyPromise;
    constructor(ctx: Context, datahome: DataHome);
    register<T>(rowKey: string, schema: z<any, T>, cordisConfig?: T): void;
    whenReady(): Promise<void>;
    get<T>(rowKey: string): T;
    start(): Promise<void>;
    ready(): void;
    protected [Service.init](): void;
    stop(): Promise<void>;
}
