/**
 * Vendor Model (Compatibility Bridge)
 * 
 * Re-exports the standard User model as Vendor.
 * All developers and services now interact with the unified User collection ('users').
 */
import { User } from './User.js';

export const Vendor = User;
export { User };
export default User;
