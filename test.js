const supabase = require('./config/supabase');
const db = require('./config/firebase');

(async () => {
  const sql = await supabase.from('productos').select('*');
  console.log('Supabase:', sql.error ? sql.error.message : 'OK');

  const nosql = await db.collection('carritos').get();
  console.log('Firestore: OK,', nosql.size, 'documento(s)');
})();