import type { SearchProvider, SearchResult } from '../integrations/search-provider.ts';
import { QueryRepository } from '../repositories/query-repository.ts';
export class RetrievalService {
  private provider: SearchProvider;
  private queries: QueryRepository;
  constructor(provider: SearchProvider, queries: QueryRepository) {
    this.provider = provider;
    this.queries = queries;
  }
  async retrieve(query: string): Promise<SearchResult[]> {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    this.queries.record(normalized);
    return this.provider.search(normalized);
  }
}
