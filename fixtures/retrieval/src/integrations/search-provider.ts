export interface SearchResult { id: string; title: string; score: number }
export interface SearchProvider { search(query: string): Promise<SearchResult[]> }
export class CatalogProvider implements SearchProvider {
  async search(query: string): Promise<SearchResult[]> {
    return [{ id: 'doc-1', title: `A guide to ${query}`, score: 0.94 }];
  }
}
