import type { SearchProvider, SearchResult } from '../integrations/search-provider.ts';
import { QueryRepository } from '../repositories/query-repository.ts';
/** Retrieves provider results and records normalized queries. */
export class RetrievalService {
  private provider: SearchProvider;
  private queries: QueryRepository;
  constructor(provider: SearchProvider, queries: QueryRepository) {
    this.provider = provider;
    this.queries = queries;
  }
  /** Normalizes a query before searching the provider. */
  async retrieve(query: string): Promise<SearchResult[]> {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    this.queries.record(normalized);
    return this.provider.search(normalized);
  }
}
