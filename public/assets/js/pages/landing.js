// landing.js — public pages: theme toggle, footer year, signed-in aware header.
import { bindThemeToggles, $$ } from '../ui.js';
import { configured, supabase } from '../supabase.js';

bindThemeToggles();
$$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });

if (configured) {
  supabase.auth.getSession().then(({ data }) => {
    const signedIn = Boolean(data.session);
    $$('[data-auth="in"]').forEach((el) => { el.hidden = !signedIn; });
    $$('[data-auth="out"]').forEach((el) => { el.hidden = signedIn; });
  });
}
