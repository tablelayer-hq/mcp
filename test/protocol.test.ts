import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computePipelineHash } from '../src/protocol/hash.ts';
import { canonicalize } from '../src/protocol/jcs.ts';

// src/protocol/ is vendored from the collector's @ctx/protocol: the lines below each
// file's VENDORED header must stay byte-for-byte the source, and the pipeline hash
// must match the protocol's golden vector (fixtures/pipelines/hash-vector.json there).

const body = (file: string) =>
  readFileSync(new URL(`../src/protocol/${file}`, import.meta.url), 'utf8')
    .split('\n')
    .filter((l) => !l.startsWith('// VENDORED'))
    .join('\n');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const vector = JSON.parse(readFileSync(new URL('./fixtures/pipeline-hash-vector.json', import.meta.url), 'utf8')) as {
  document: Record<string, unknown>;
  documentWithDefaults: Record<string, unknown>;
  canonical: string;
  hash: string;
};

describe('vendored protocol', () => {
  it('is byte-for-byte the collector source it was copied from', () => {
    expect(sha(body('pipeline.ts'))).toBe('17e16899311fedf6825796d487b1f882a7c64d424ea2f5f072b236af1016c68a');
    expect(sha(body('jcs.ts'))).toBe('2608a5b9aa4c575af376d7007d01d8a1cf32b9326408434f4d9710796dbac8b1');
    // computePipelineHash with its doc comment, as in signing.ts, after two imports.
    expect(sha(body('hash.ts'))).toBe('87cae05593e28eddcfeba231067ec4b46b65c1e228533f7f36e06ab5afe68b14');
  });

  it('computes the golden pipeline hash, with or without defaults spelled out', () => {
    expect(vector.hash).toBe('sha256:1ad1308e4773ef5fdc654118529473c73413795366df63de03b4cabd164814ac');
    expect(computePipelineHash(vector.document as never)).toBe(vector.hash);
    expect(computePipelineHash(vector.documentWithDefaults as never)).toBe(vector.hash);
    const { hash: _h, signature: _s, ...withoutSigning } = vector.documentWithDefaults;
    expect(canonicalize(withoutSigning)).toBe(vector.canonical);
    expect(`sha256:${sha(vector.canonical)}`).toBe(vector.hash);
  });

  it('ignores hash, kid and signature fields, and rejects the as-written form as the hash', () => {
    expect(computePipelineHash({ ...vector.document, hash: `sha256:${'0'.repeat(64)}`, kid: 'k1', signature: 'ed25519:x' } as never)).toBe(vector.hash);
    expect(`sha256:${sha(canonicalize(vector.document))}`).not.toBe(vector.hash);
  });
});
