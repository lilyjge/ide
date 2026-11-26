import { RetrievalService } from '../services/retrieval-service.ts';
export async function searchRoute(service: RetrievalService, request: { query: string }) {
  return { status: 200, results: await service.retrieve(request.query) };
}
