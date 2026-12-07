import z from '@deepseek-ai/schemastery';
import type { Volatile } from '@deepseek-ai/cordis';
export declare const seedPolicySchema: z<any, SeedPolicy>;
export declare const seedSchema: z<any, SeedConfig>;
export declare const logLevelSchema: z<any, LogLevel>;
export declare const logOutputSchema: z<any, LogOutput>;
export declare const logSchema: z<any, any>;
export declare const baseSchema: z<any, BaseConfig>;
export interface BaseConfig {
    seed: SeedConfig;
    log: Volatile<LogConfig>;
}
export type SeedPolicy = 'create-if-not-absent' | 'overwrite';
export interface SeedRule {
    path: string;
    policy: SeedPolicy;
}
export interface SeedConfig {
    default: SeedPolicy;
    rules: SeedRule[];
}
export type LogLevel = 'OFF' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
export interface LogOutput {
    path: string;
    level: LogLevel;
    outputType: 'file';
    file: string;
    maxSize: string | number;
    retentionPeriod: string | number;
}
export interface LogConfig {
    outputs: LogOutput[];
}
