// Flip to true to give every ship side thrust from the start, ignoring the
// sideEngines powerup gate. Flip back to false to return it to an upgrade.
// Same flag also pulls the sideEngines powerup from the drop pool (see
// Canister.POWERUP_KINDS) so the two never disagree. Lives in its own
// import-free module because Canister reads it at load time, and shipPhysics'
// import graph loops back to Canister.
export const SIDE_THRUST_ALWAYS_ON = true;
