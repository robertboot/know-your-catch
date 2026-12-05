/* Draws the temperature-break lines off the main thread.
   Gets a window of the sea-temperature grid (°F, NaN for land), returns
   the lines for it. Same code the server used for the Gulf file
   (supabase/functions/_shared/isotherms.js). Computing them here, for the
   water on screen, is what lets the lines cover the whole area: done once
   for the whole area on the server it ran over the server's 2-second
   compute limit (2026-12-02). */
import { isotherms } from '../supabase/functions/_shared/isotherms.js';

self.onmessage = (e) => {
  const { id, lats, lons, values, tolerance, minPoints } = e.data;
  try {
    const out = isotherms({ lats, lons, values }, { tolerance, minPoints });
    self.postMessage({ id, ok: true, ...out });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err) });
  }
};
