/**
 * The rate a boarding's nights count at: the booking's price (what the booking site charged),
 * else the dog's rate, else 0 (REQ-203). A booking price of 0 is a price: the dog's rate is not
 * used. Its own module with no imports, so plain Node (`check:daily`, #312) runs the same rule
 * as pay.
 * @param {Object} boarding - Boarding with nightRate
 * @param {Object} [dog] - Dog with nightRate
 * @returns {number}
 */
export function nightRate(boarding, dog) {
  return boarding.nightRate ?? dog?.nightRate ?? 0;
}
