use aiken/crypto.{sha2_256}
use aiken/primitive/bytearray
use cardano/assets.{AssetName, PolicyId}

/// A TailScout risk attestation for one Cardano native token, anchored
/// on-chain as the inline datum of a UTxO holding the attestation token.
///
/// - `score` is the TailScout composite score, 0..100.
/// - `brief_hash` is the SHA-256 of the published evidence brief (32 bytes),
///   so the score can always be traced back to the exact brief that produced
///   it.
/// - `issued_at` / `expires_at` are POSIX milliseconds. Attestations are
///   short-lived on purpose: a stale score must never unlock vesting.
pub type AttestationDatum {
  token_policy: PolicyId,
  token_name: AssetName,
  score: Int,
  brief_hash: ByteArray,
  issued_at: Int,
  expires_at: Int,
}

/// The attestation token name for a scored token: the first 28 bytes of
/// SHA-256(policy_id ++ asset_name). Binding the name to the token identity
/// means an attestation minted for one token can never be presented as an
/// attestation for another, and re-attesting the same token reuses the name
/// (freshness is carried by the datum, not the name).
pub fn attestation_name(
  token_policy: PolicyId,
  token_name: AssetName,
) -> AssetName {
  bytearray.slice(sha2_256(bytearray.concat(token_policy, token_name)), 0, 28)
}

/// Well-formedness rules every attestation datum must satisfy, checked both
/// when the attestation is minted and when the score gate reads it.
pub fn datum_well_formed(datum: AttestationDatum) -> Bool {
  datum.score >= 0 && datum.score <= 100 && datum.expires_at > datum.issued_at && bytearray.length(
    datum.brief_hash,
  ) == 32
}
