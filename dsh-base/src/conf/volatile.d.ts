import type { Volatile } from '@deepseek-ai/cordis';
export declare function readLive<T>(value: Volatile<T> | T): T;
export declare function writeLive<T>(ref: Volatile<T>, snapshot: T): void;
export declare function mockLive<T>(value: T): Volatile<T>;
export declare function isLiveRef(value: unknown): value is Volatile<unknown>;
