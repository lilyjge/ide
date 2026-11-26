export interface Store { get(key: string): string }
export class Base { label(): string { return 'base'; } }
export const normalize = (input: string): string => input.trim();
export type Key = string;
export enum Mode { Fast, Slow }
