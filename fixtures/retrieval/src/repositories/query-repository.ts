export class QueryRepository {
  private history: string[] = [];
  record(query: string): void { this.history.push(query); }
  recent(): string[] { return this.history.slice(-10); }
}
