require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

console.log('URL:', JSON.stringify(process.env.SUPABASE_URL));
console.log('Key empieza con:', process.env.SUPABASE_SERVICE_KEY?.slice(0, 12));

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

(async () => {
  const { data, error } = await supabase.from('productos').select('*');
  console.log('Error:', error);
  console.log('Filas:', data?.length);
})();