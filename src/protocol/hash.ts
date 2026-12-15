// VENDORED from the collector's @ctx/protocol (computePipelineHash in packages/protocol/src/signing.ts) until that package is published;
// VENDORED replace this copy with the @ctx/protocol import then. Lines below this header are byte-for-byte
// VENDORED the source (test/protocol.test.ts checks their SHA-256); never edit them here, re-sync instead.
import { jcsHash } from './jcs.ts';
import { Pipeline, type PipelineInput } from './pipeline.ts';

/**
 * A pipeline's hash: `sha256:` + SHA-256 (hex) of the RFC 8785 (JCS) canonical form of
 * the definition parsed by this package's `Pipeline` schema (defaults applied), without
 * its `hash`, `kid` and `signature` fields. A document with or without its defaults spelled out
 * gets one hash. Signed or not, every executor computes it the same way; the control
 * plane stores it per version. Throws when the document is not a valid pipeline.
 */
export function computePipelineHash(pipeline: PipelineInput): string {
  const { hash: _h, signature: _s, kid: _k, ...body } = Pipeline.parse(pipeline);
  return jcsHash(body);
}
