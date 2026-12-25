// The Vix Code mark as nine lanes (src-tauri/icons/icon.svg): three faces of three. Each face's lanes run along one
// axis, so a lane can arrive, fill and empty along its own length.

export type Face = "agents" | "model" | "account";

export interface Lane {
  face: Face;
  d: string;
  /** Unit vector along the lane, pointing from the cube's middle outwards: where it comes from. */
  out: readonly [number, number];
  /** Maps flat content onto the face, with its origin at the lane's start. */
  matrix: string;
}

const lane = (face: Face, d: string, out: readonly [number, number], matrix: string): Lane => ({ face, d, out, matrix });

/** Left (agents), right (model), top (account); in each, the order they fill in. */
export const LANES: readonly Lane[] = [
  lane("agents", "M146.4 202.3L146.4 358.7L112.2 339.0L112.2 182.5Z", [0, 1], "matrix(1 .5774 0 1 112.2 182.5)"),
  lane("agents", "M197.1 231.5L197.1 388.0L162.9 368.3L162.9 211.8Z", [0, 1], "matrix(1 .5774 0 1 162.9 211.8)"),
  lane("agents", "M247.7 260.8L247.7 417.2L213.6 397.5L213.6 241.1Z", [0, 1], "matrix(1 .5774 0 1 213.6 241.1)"),
  lane("model", "M264.3 260.8L399.8 182.5L399.8 222.0L264.3 300.2Z", [0.866, -0.5], "matrix(1 -.5774 0 1 264.3 260.8)"),
  lane("model", "M264.3 319.3L399.8 241.1L399.8 280.5L264.3 358.7Z", [0.866, -0.5], "matrix(1 -.5774 0 1 264.3 319.3)"),
  lane("model", "M264.3 377.8L399.8 299.6L399.8 339.0L264.3 417.2Z", [0.866, -0.5], "matrix(1 -.5774 0 1 264.3 377.8)"),
  lane("account", "M357.4 187.9L221.9 109.7L256.0 90.0L391.5 168.2Z", [-0.866, -0.5], ""),
  lane("account", "M306.7 217.2L171.2 139.0L205.3 119.3L340.8 197.5Z", [-0.866, -0.5], ""),
  lane("account", "M256.0 246.5L120.5 168.2L154.6 148.5L290.1 226.7Z", [-0.866, -0.5], ""),
];

/** The mark with the same margin all round. */
export const VIEW = "86 86 340 340";
