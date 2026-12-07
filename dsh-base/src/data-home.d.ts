import { Service, type Context } from '@deepseek-ai/cordis';
import { type SeedConfig, type SeedRule, type SeedPolicy } from './schema.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        datahome: DataHome;
    }
}
export declare class DataHome extends Service {
    private readonly root;
    private readonly seedDirs;
    constructor(ctx: Context);
    getPath(): string;
    register(seedDir: string): void;
    start(): Promise<void>;
    protected [Service.init](): void;
    stop(): Promise<void>;
    private readSeedConfig;
}
export declare function collectFiles(root: string): string[];
export declare function matches(rel: string, rule: SeedRule): boolean;
export declare function resolvePolicy(rel: string, seed: SeedConfig, counts: Map<SeedRule, number>): SeedPolicy;
