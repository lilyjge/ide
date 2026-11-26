import { CatalogProvider } from './integrations/search-provider.ts';
import { QueryRepository } from './repositories/query-repository.ts';
import { RetrievalService } from './services/retrieval-service.ts';
import { searchRoute } from './api/search-route.ts';
export const service = new RetrievalService(new CatalogProvider(), new QueryRepository());
export const search = (query: string) => searchRoute(service, { query });
