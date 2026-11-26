import {Base,normalize,type Store} from '@lib/base';
export {normalize} from './base';
export class MemoryStore extends Base implements Store {
  get(key: string): string { return normalize(key); }
}
export function lookup(key: string): string;
export function lookup(key: number): string;
export function lookup(key: string | number): string { return new MemoryStore().get(String(key)); }
export async function dynamic(name: string) { return import(name); }
