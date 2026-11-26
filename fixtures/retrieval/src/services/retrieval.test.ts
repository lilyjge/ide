import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RetrievalService} from './retrieval-service.ts';
import {QueryRepository} from '../repositories/query-repository.ts';
test('normalizes queries and preserves results', async()=>{let observed='';const service=new RetrievalService({search:async q=>{observed=q;return [{id:'1',title:q,score:1}];}},new QueryRepository());assert.equal((await service.retrieve('  HELLO '))[0].title,'hello');assert.equal(observed,'hello');assert.deepEqual(await service.retrieve(' '),[]);});
