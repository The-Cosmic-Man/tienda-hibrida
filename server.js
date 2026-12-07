require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { FieldValue } = require('firebase-admin/firestore');
const supabase = require('./config/supabase');
const db = require('./config/firebase');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// ---------- PRODUCTOS (SQL) ----------
app.get('/api/productos', async (req, res) => {
  const { data, error } = await supabase.from('productos').select('*').order('id');
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

// ---------- USUARIOS (SQL + Firestore) ----------
// CREATE: usuario en SQL y carrito vacío en Firestore con el mismo id
app.post('/api/usuarios', async (req, res) => {
  const { nombre, email } = req.body;
  const { data, error } = await supabase
    .from('usuarios').insert({ nombre, email }).select().single();
  if (error) return res.status(400).json({ error: error.message });

  await db.collection('carritos').doc(data.id).set({
    usuario_id: data.id,
    items: [],
    actualizado: FieldValue.serverTimestamp()
  });
  res.status(201).json(data);
});

// READ: cruza ambas bases con usuario_id
app.get('/api/usuarios/:id', async (req, res) => {
  const { id } = req.params;
  const { data: usuario, error } = await supabase
    .from('usuarios').select('*').eq('id', id).single();
  if (error) return res.status(404).json({ error: 'Usuario no encontrado' });

  const snap = await db.collection('carritos').doc(id).get();
  res.json({ usuario, carrito: snap.exists ? snap.data() : null });
});

// UPDATE: nombre en SQL
app.put('/api/usuarios/:id', async (req, res) => {
  const { data, error } = await supabase
    .from('usuarios').update({ nombre: req.body.nombre })
    .eq('id', req.params.id).select().single();
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

// DELETE: borra en SQL y limpia carrito y reseñas en Firestore
app.delete('/api/usuarios/:id', async (req, res) => {
  const { id } = req.params;
  const { error } = await supabase.from('usuarios').delete().eq('id', id);
  if (error) return res.status(400).json({ error: error.message });

  const batch = db.batch();
  batch.delete(db.collection('carritos').doc(id));
  const resenas = await db.collection('resenas').where('usuario_id', '==', id).get();
  resenas.forEach(d => batch.delete(d.ref));
  await batch.commit();
  res.json({ ok: true });
});

// ---------- CARRITO (Firestore, precios leídos de SQL) ----------
app.post('/api/carrito/:usuarioId', async (req, res) => {
  const { usuarioId } = req.params;
  const productoId = Number(req.body.producto_id);
  const cantidad = Number(req.body.cantidad) || 1;

  const { data: prod, error } = await supabase
    .from('productos').select('id,nombre,precio').eq('id', productoId).single();
  if (error) return res.status(404).json({ error: 'Producto no encontrado' });

  const ref = db.collection('carritos').doc(usuarioId);
  await db.runTransaction(async t => {
    const snap = await t.get(ref);
    const items = snap.exists ? snap.data().items : [];
    const i = items.findIndex(x => x.producto_id === prod.id);
    if (i >= 0) items[i].cantidad += cantidad;
    else items.push({
      producto_id: prod.id, nombre: prod.nombre,
      precio: Number(prod.precio), cantidad
    });
    t.set(ref, {
      usuario_id: usuarioId, items,
      actualizado: FieldValue.serverTimestamp()
    });
  });
  res.json({ ok: true });
});

app.delete('/api/carrito/:usuarioId/:productoId', async (req, res) => {
  const ref = db.collection('carritos').doc(req.params.usuarioId);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: 'Carrito no encontrado' });
  const items = snap.data().items.filter(
    x => x.producto_id !== Number(req.params.productoId)
  );
  await ref.update({ items, actualizado: FieldValue.serverTimestamp() });
  res.json({ ok: true });
});

// ---------- PEDIDOS (lee Firestore, escribe SQL, vacía Firestore) ----------
app.post('/api/pedidos/:usuarioId', async (req, res) => {
  const { usuarioId } = req.params;
  const ref = db.collection('carritos').doc(usuarioId);
  const snap = await ref.get();
  const items = snap.exists ? snap.data().items : [];
  if (!items.length) return res.status(400).json({ error: 'El carrito está vacío' });

  const total = items.reduce((s, i) => s + i.precio * i.cantidad, 0);
  const { data: pedido, error } = await supabase
    .from('pedidos').insert({ usuario_id: usuarioId, total }).select().single();
  if (error) return res.status(400).json({ error: error.message });

  const detalle = items.map(i => ({
    pedido_id: pedido.id, producto_id: i.producto_id,
    cantidad: i.cantidad, precio_unitario: i.precio
  }));
  const { error: e2 } = await supabase.from('detalle_pedido').insert(detalle);
  if (e2) {
    await supabase.from('pedidos').delete().eq('id', pedido.id);
    return res.status(400).json({ error: e2.message });
  }

  await ref.update({ items: [], actualizado: FieldValue.serverTimestamp() });
  res.status(201).json({ pedido, detalle });
});

app.get('/api/pedidos/:usuarioId', async (req, res) => {
  const { data, error } = await supabase
    .from('pedidos').select('*, detalle_pedido(*)')
    .eq('usuario_id', req.params.usuarioId).order('id', { ascending: false });
  if (error) return res.status(400).json({ error: error.message });
  res.json(data);
});

// ---------- RESEÑAS (Firestore, documentos anidados) ----------
app.post('/api/resenas', async (req, res) => {
  const { producto_id, usuario_id, calificacion, comentario } = req.body;
  const doc = await db.collection('resenas').add({
    producto_id: Number(producto_id), usuario_id,
    calificacion: Number(calificacion), comentario,
    respuestas: [], fecha: FieldValue.serverTimestamp()
  });
  res.status(201).json({ id: doc.id });
});

app.get('/api/resenas/:productoId', async (req, res) => {
  const snap = await db.collection('resenas')
    .where('producto_id', '==', Number(req.params.productoId)).get();
  res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
});

app.put('/api/resenas/:id', async (req, res) => {
  await db.collection('resenas').doc(req.params.id)
    .update({ comentario: req.body.comentario });
  res.json({ ok: true });
});

app.post('/api/resenas/:id/respuestas', async (req, res) => {
  await db.collection('resenas').doc(req.params.id).update({
    respuestas: FieldValue.arrayUnion({
      autor: req.body.autor, texto: req.body.texto,
      fecha: new Date().toISOString()
    })
  });
  res.json({ ok: true });
});

app.delete('/api/resenas/:id', async (req, res) => {
  await db.collection('resenas').doc(req.params.id).delete();
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Servidor en http://localhost:' + PORT));