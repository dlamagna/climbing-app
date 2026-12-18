// The URL a routine's API trigger shows. Anything else is refused, so the token only goes to Anthropic.
// Its own file so the app can share it without pulling in server code.
export const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;
