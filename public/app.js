'use strict';

document.getElementById('app').innerHTML = `
  <header class="hero"><div class="wrap">
    <div class="brand">
      <img class="brand-logo" src="/logo.png" alt="Logo da loja">
      <div>
        <p class="eyebrow">Cardápio online</p>
        <h1 id="storeName">Meu Cardápio</h1>
      </div>
    </div>
    <p class="subtitle">Escolha seus itens e envie o pedido pelo WhatsApp.</p>
    <nav class="tabs" aria-label="Áreas do cardápio">
      <button id="tabMenu" class="tab active" type="button">Cardápio</button>
      <button id="tabAdmin" class="tab" type="button">Gerenciar</button>
    </nav>
  </div></header>

  <main class="wrap">
    <section id="menuView">
      <div class="toolbar"><input id="search" type="search" placeholder="Buscar no cardápio..." aria-label="Buscar no cardápio"></div>
      <div id="categories" class="categories"></div>
      <div id="items" class="items"></div>
      <p id="emptyMenu" class="empty hidden">Nenhum item encontrado. Cadastre os itens na aba Gerenciar.</p>
    </section>

    <section id="adminView" class="hidden">
      <div id="loginBox" class="panel">
        <h2>Entrar para gerenciar</h2>
        <p>Use a senha definida em <strong>ADMIN_PASSWORD</strong> no servidor.</p>
        <form id="loginForm" class="grid">
          <label>Senha<input id="adminPassword" type="password" autocomplete="current-password" required></label>
          <div><button class="btn primary" type="submit">Entrar</button></div>
        </form>
      </div>

      <div id="adminBox" class="hidden">
        <div class="admin-head"><h2>Gerenciar cardápio</h2><button id="logout" class="btn ghost" type="button">Sair</button></div>

        <form id="settingsForm" class="panel grid">
          <h3>Dados da loja</h3>
          <label>Nome da loja<input id="setStoreName" required maxlength="120"></label>
          <label>WhatsApp que recebe pedidos (com DDD)<input id="setWhatsapp" inputmode="numeric" placeholder="Ex.: 11999999999" maxlength="30"></label>
          <label>Taxa padrão / outros bairros (R$)<input id="setDeliveryFee" inputmode="decimal" placeholder="0,00"></label>
          <label>Chave Pix (opcional)<input id="setPixKey" maxlength="200"></label>
          <label class="full">Taxas por bairro (um por linha: Bairro = valor)<textarea id="setDeliveryZones" rows="6" placeholder="Ex.:&#10;Centro = 5,00&#10;Jardim América = 7,00"></textarea></label>
          <div class="full"><button class="btn primary" type="submit">Salvar dados da loja</button></div>
        </form>

        <form id="itemForm" class="panel grid">
          <h3 id="itemFormTitle">Adicionar item</h3>
          <input id="itemId" type="hidden">
          <label>Nome do item *<input id="itemName" required maxlength="120" placeholder="Ex.: X-Burger"></label>
          <label>Categoria<input id="itemCategory" maxlength="80" placeholder="Ex.: Lanches"></label>
          <label>Preço (R$) *<input id="itemPrice" required inputmode="decimal" placeholder="25,90"></label>
          <label>Link da foto (opcional)<input id="itemImage" type="url" placeholder="https://..."></label>
          <label class="full">Descrição<textarea id="itemDescription" rows="3" maxlength="600" placeholder="Ingredientes, tamanho, observações..."></textarea></label>
          <label class="check full"><input id="itemAvailable" type="checkbox" checked> Item disponível (desmarque para mostrar como esgotado)</label>
          <div class="actions full">
            <button class="btn primary" type="submit">Salvar item</button>
            <button id="cancelEdit" class="btn ghost hidden" type="button">Cancelar edição</button>
          </div>
        </form>

        <div class="panel"><h3>Itens cadastrados</h3><div id="adminItems"></div></div>
      </div>
    </section>
  </main>

  <button id="cartBar" class="cart-bar hidden" type="button"></button>

  <div id="checkout" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="checkoutTitle">
    <div class="modal-card">
      <div class="modal-head"><h2 id="checkoutTitle">Seu pedido</h2><button id="closeCheckout" class="icon-btn" type="button" aria-label="Fechar">×</button></div>
      <div id="cartLines"></div>
      <form id="checkoutForm" class="grid">
        <label>Seu nome *<input id="customerName" required maxlength="120"></label>
        <label>Entrega ou retirada?
          <select id="fulfillment"><option value="Entrega">Entrega</option><option value="Retirada">Retirada</option></select>
        </label>
        <label id="neighborhoodLabel" class="full hidden">Bairro da entrega *<select id="customerNeighborhood"></select></label>
        <label id="addressLabel" class="full">Endereço de entrega *<input id="customerAddress" maxlength="300" placeholder="Rua, número, bairro e referência"></label>
        <label>Forma de pagamento<select id="payment"><option>Pix</option><option>Cartão</option><option>Dinheiro</option></select></label>
        <label>Observações<input id="notes" maxlength="300" placeholder="Ex.: sem cebola"></label>
        <div id="totals" class="totals full"></div>
        <button class="btn whatsapp full" type="submit">Enviar pedido pelo WhatsApp</button>
      </form>
    </div>
  </div>
  <div id="variantModal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="variantTitle">
    <div class="modal-card">
      <div class="modal-head"><h2 id="variantTitle"></h2><button id="closeVariant" class="icon-btn" type="button" aria-label="Fechar">×</button></div>
      <p id="variantDescription" class="description"></p>
      <p class="variant-question">Qual carne você quer?</p>
      <div id="variantOptions"></div>
      <button id="doneVariant" class="btn primary full-btn" type="button">Pronto</button>
    </div>
  </div>
  <div id="toast" class="toast hidden" role="status"></div>
`;

const $ = (id) => document.getElementById(id);
let settings = { store_name: 'Meu Cardápio', whatsapp: '', delivery_fee_cents: 0, delivery_zones: [], pix_key: '' };
let items = [];
let cart = new Map();
let activeCategory = 'Todos';
let isAdmin = false;
let currentGroupKey = null;
let pendingDeleteId = null;

const money = (cents) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Algo deu errado. Tente de novo.');
  return data;
}

function parsePriceToCents(value) {
  const normalized = String(value).trim().replace(/\./g, '').replace(',', '.');
  const number = Number(normalized);
  if (!Number.isFinite(number) || number < 0) throw new Error('Informe um preço válido, ex.: 25,90');
  return Math.round(number * 100);
}

function centsToInput(cents) {
  return (cents / 100).toFixed(2).replace('.', ',');
}

async function loadMenu() {
  const data = await api('/api/menu');
  settings = data.settings;
  items = data.items;
  document.title = settings.store_name || 'Cardápio online';
  $('storeName').textContent = settings.store_name || 'Meu Cardápio';
  renderCategories();
  renderNeighborhoods();
  renderItems();
  renderAdminItems();
  fillSettings();
  updateCartBar();
}

function renderCategories() {
  const categoryOrder = { 'Hambúrgueres': 0, 'Combos': 1, 'Batatas': 2, 'Açaí': 3 };
  const categories = ['Todos', ...new Set(items.map((item) => item.category || 'Cardápio'))]
    .sort((x, y) => (x === 'Todos' ? -1 : y === 'Todos' ? 1
      : (categoryOrder[x] ?? 4) - (categoryOrder[y] ?? 4) || x.localeCompare(y, 'pt-BR')));
  if (!categories.includes(activeCategory)) activeCategory = 'Todos';
  $('categories').innerHTML = categories.map((category) => `
    <button type="button" class="chip ${category === activeCategory ? 'active' : ''}" data-category="${escapeHtml(category)}">${escapeHtml(category)}</button>
  `).join('');
  document.querySelectorAll('[data-category]').forEach((button) => {
    button.addEventListener('click', () => {
      activeCategory = button.dataset.category;
      renderCategories();
      renderItems();
    });
  });
}

const VARIANT_PATTERN = /^(.+?)\s*\((carne industrial|carne artesanal)\)$/i;

function groupItems(list) {
  const groups = new Map();
  for (const item of list) {
    const match = item.name.match(VARIANT_PATTERN);
    const baseName = match ? match[1].trim() : item.name;
    const variantLabel = match ? match[2].toLowerCase() : null;
    const key = `${item.category}::${baseName.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { key, baseName, category: item.category, variants: [] });
    groups.get(key).variants.push({ ...item, variantLabel });
  }
  for (const group of groups.values()) {
    group.variants.sort((x, y) => x.price_cents - y.price_cents);
    group.isVariantGroup = group.variants.length > 1 && group.variants.every((v) => v.variantLabel);
  }
  const categoryOrder = { 'Hambúrgueres': 0, 'Combos': 1, 'Batatas': 2, 'Açaí': 3 };
  const nameOrder = [
    'Classic Burger', 'Bacon Prime', 'Americano', 'X Calabresa', 'X Frango', 'Big Monstro', 'Onion BBQ',
    'Combo Classic', 'Combo Dupla Perfeita', 'Combo Família',
    'Batata Grande', 'Batata Pequena', 'Batata Mini',
  ];
  const rank = (list, value, fallback) => {
    const index = list.indexOf(value);
    return index === -1 ? fallback : index;
  };
  return [...groups.values()].sort((x, y) =>
    (categoryOrder[x.category] ?? 4) - (categoryOrder[y.category] ?? 4)
    || rank(nameOrder, x.baseName, 99) - rank(nameOrder, y.baseName, 99)
    || x.baseName.localeCompare(y.baseName, 'pt-BR'));
}

function renderItems() {
  const query = $('search').value.trim().toLowerCase();
  const visible = items.filter((item) => {
    const inCategory = activeCategory === 'Todos' || item.category === activeCategory;
    const inSearch = !query || `${item.name} ${item.description} ${item.category}`.toLowerCase().includes(query);
    return inCategory && inSearch;
  });
  const groups = groupItems(visible);
  $('emptyMenu').classList.toggle('hidden', groups.length > 0);
  $('items').innerHTML = groups.map((group) => {
    const first = group.variants[0];
    const image = group.variants.find((v) => v.image_url)?.image_url || '';
    const anyAvailable = group.variants.some((v) => v.available);
    let foot;
    if (!anyAvailable) {
      foot = '<span class="sold-out">Esgotado</span>';
    } else if (group.isVariantGroup) {
      const totalQty = group.variants.reduce((sum, v) => sum + (cart.get(v.id) || 0), 0);
      foot = `<button type="button" class="btn primary choose-btn" data-choose="${escapeHtml(group.key)}">${totalQty ? `Escolher (${totalQty} no pedido)` : 'Escolher a carne'}</button>`;
    } else {
      const qty = cart.get(first.id) || 0;
      foot = `<div class="qty">
                <button type="button" data-dec="${first.id}" aria-label="Diminuir">−</button>
                <strong>${qty}</strong>
                <button type="button" data-inc="${first.id}" aria-label="Adicionar">+</button>
              </div>`;
    }
    const priceLabel = group.isVariantGroup
      ? `<span class="price-from">a partir de</span> ${money(first.price_cents)}`
      : money(first.price_cents);
    return `
      <article class="card">
        ${image ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(group.baseName)}" loading="lazy">` : ''}
        <div class="card-body">
          <div class="category-label">${escapeHtml(group.category)}</div>
          <h3>${escapeHtml(group.baseName)}</h3>
          <p class="description">${escapeHtml(first.description)}</p>
          <div class="card-foot">
            <span class="price">${priceLabel}</span>
            ${foot}
          </div>
        </div>
      </article>`;
  }).join('');

  document.querySelectorAll('[data-inc]').forEach((button) => button.addEventListener('click', () => changeQty(Number(button.dataset.inc), 1)));
  document.querySelectorAll('[data-dec]').forEach((button) => button.addEventListener('click', () => changeQty(Number(button.dataset.dec), -1)));
  document.querySelectorAll('[data-choose]').forEach((button) => button.addEventListener('click', () => openVariant(button.dataset.choose)));
}

function openVariant(groupKey) {
  currentGroupKey = groupKey;
  renderVariant();
  $('variantModal').classList.remove('hidden');
}

function renderVariant() {
  const group = groupItems(items).find((candidate) => candidate.key === currentGroupKey);
  if (!group) return;
  $('variantTitle').textContent = group.baseName;
  $('variantDescription').textContent = group.variants[0].description;
  $('variantOptions').innerHTML = group.variants.map((variant) => {
    const qty = cart.get(variant.id) || 0;
    const label = variant.variantLabel === 'carne artesanal' ? 'Carne artesanal' : 'Carne industrial';
    return `
      <div class="variant-row">
        <div>
          <strong>${label}</strong>
          <small>${variant.available ? money(variant.price_cents) : 'Esgotado'}</small>
        </div>
        <div class="qty">
          <button type="button" data-var-dec="${variant.id}" aria-label="Diminuir" ${variant.available ? '' : 'disabled'}>−</button>
          <strong>${qty}</strong>
          <button type="button" data-var-inc="${variant.id}" aria-label="Adicionar" ${variant.available ? '' : 'disabled'}>+</button>
        </div>
      </div>`;
  }).join('');
  document.querySelectorAll('[data-var-inc]').forEach((button) => button.addEventListener('click', () => changeQty(Number(button.dataset.varInc), 1)));
  document.querySelectorAll('[data-var-dec]').forEach((button) => button.addEventListener('click', () => changeQty(Number(button.dataset.varDec), -1)));
}

function cartEntries() {
  return [...cart.entries()]
    .map(([id, qty]) => ({ item: items.find((item) => item.id === id), qty }))
    .filter((entry) => entry.item && entry.qty > 0);
}

function deliveryZones() {
  return Array.isArray(settings.delivery_zones) ? settings.delivery_zones : [];
}

function renderNeighborhoods() {
  const zones = deliveryZones();
  const select = $('customerNeighborhood');
  const current = select.value;
  select.innerHTML = [
    '<option value="">Selecione o bairro</option>',
    ...zones.map((zone, index) => `<option value="${index}">${escapeHtml(zone.name)} — ${money(zone.fee_cents)}</option>`),
    '<option value="outro">Outro bairro (consultar taxa)</option>',
  ].join('');
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

function selectedZone() {
  const value = $('customerNeighborhood').value;
  if (value === '' || value === 'outro') return null;
  return deliveryZones()[Number(value)] || null;
}

function totals() {
  const subtotal = cartEntries().reduce((sum, { item, qty }) => sum + item.price_cents * qty, 0);
  const isDelivery = $('fulfillment').value === 'Entrega' && subtotal > 0;
  const zone = isDelivery ? selectedZone() : null;
  const delivery = isDelivery ? (zone ? zone.fee_cents : settings.delivery_fee_cents) : 0;
  const deliveryUnknown = isDelivery && deliveryZones().length > 0 && !zone && !settings.delivery_fee_cents;
  return { subtotal, delivery, total: subtotal + delivery, zone, deliveryUnknown };
}

function changeQty(id, delta) {
  const next = Math.max(0, (cart.get(id) || 0) + delta);
  if (next) cart.set(id, next); else cart.delete(id);
  renderItems();
  updateCartBar();
  if (!$('variantModal').classList.contains('hidden')) renderVariant();
  if (!$('checkout').classList.contains('hidden')) renderCheckout();
}

function updateCartBar() {
  const entries = cartEntries();
  const count = entries.reduce((sum, entry) => sum + entry.qty, 0);
  const bar = $('cartBar');
  bar.classList.toggle('hidden', count === 0);
  if (count) bar.textContent = `Ver pedido (${count} ${count === 1 ? 'item' : 'itens'}) • ${money(totals().subtotal)}`;
}

function renderCheckout() {
  const entries = cartEntries();
  $('cartLines').innerHTML = entries.map(({ item, qty }) => `
    <div class="cart-line"><span>${qty}× ${escapeHtml(item.name)}</span><strong>${money(item.price_cents * qty)}</strong></div>
  `).join('') || '<p>Seu pedido está vazio.</p>';
  const { subtotal, delivery, total, deliveryUnknown } = totals();
  $('totals').innerHTML = `
    <div><span>Subtotal</span><span>${money(subtotal)}</span></div>
    <div><span>Entrega</span><span>${deliveryUnknown ? 'A consultar' : (delivery ? money(delivery) : 'Grátis / retirada')}</span></div>
    ${settings.pix_key ? `<div><span>Chave Pix</span><span>${escapeHtml(settings.pix_key)}</span></div>` : ''}
    <div class="grand"><span>Total</span><span>${money(total)}</span></div>`;
  $('addressLabel').classList.toggle('hidden', $('fulfillment').value !== 'Entrega');
  $('customerAddress').required = $('fulfillment').value === 'Entrega';
  const showNeighborhood = $('fulfillment').value === 'Entrega' && deliveryZones().length > 0;
  $('neighborhoodLabel').classList.toggle('hidden', !showNeighborhood);
  $('customerNeighborhood').required = showNeighborhood;
}

function showView(admin) {
  $('menuView').classList.toggle('hidden', admin);
  $('adminView').classList.toggle('hidden', !admin);
  $('tabMenu').classList.toggle('active', !admin);
  $('tabAdmin').classList.toggle('active', admin);
  if (admin) checkAdmin();
}

async function checkAdmin() {
  try {
    const data = await api('/api/admin/me');
    isAdmin = data.admin;
  } catch {
    isAdmin = false;
  }
  $('loginBox').classList.toggle('hidden', isAdmin);
  $('adminBox').classList.toggle('hidden', !isAdmin);
}

function fillSettings() {
  $('setStoreName').value = settings.store_name || '';
  $('setWhatsapp').value = settings.whatsapp || '';
  $('setDeliveryFee').value = centsToInput(settings.delivery_fee_cents || 0);
  $('setDeliveryZones').value = deliveryZones().map((zone) => `${zone.name} = ${centsToInput(zone.fee_cents)}`).join('\n');
  $('setPixKey').value = settings.pix_key || '';
}

function renderAdminItems() {
  $('adminItems').innerHTML = items.length ? items.map((item) => `
    <div class="admin-item">
      <div>
        <strong>${escapeHtml(item.name)}</strong> — ${money(item.price_cents)}
        <small>${escapeHtml(item.category)} • ${item.available ? 'Disponível' : 'Esgotado'}</small>
        <small>${escapeHtml(item.description)}</small>
      </div>
      <div class="admin-actions">
        <button class="btn ghost" type="button" data-edit="${item.id}">Editar</button>
        <button class="btn ghost" type="button" data-delete="${item.id}">${pendingDeleteId === item.id ? 'Confirmar apagar?' : 'Apagar'}</button>
      </div>
    </div>`).join('') : '<p>Nenhum item cadastrado ainda.</p>';

  document.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => editItem(Number(button.dataset.edit))));
  document.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', () => deleteItem(Number(button.dataset.delete))));
}

function resetItemForm() {
  $('itemForm').reset();
  $('itemId').value = '';
  $('itemAvailable').checked = true;
  $('itemFormTitle').textContent = 'Adicionar item';
  $('cancelEdit').classList.add('hidden');
}

function editItem(id) {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) return;
  $('itemId').value = item.id;
  $('itemName').value = item.name;
  $('itemCategory').value = item.category;
  $('itemPrice').value = centsToInput(item.price_cents);
  $('itemImage').value = item.image_url;
  $('itemDescription').value = item.description;
  $('itemAvailable').checked = item.available;
  $('itemFormTitle').textContent = 'Editar item';
  $('cancelEdit').classList.remove('hidden');
  $('itemForm').scrollIntoView({ behavior: 'smooth' });
}

async function deleteItem(id) {
  if (pendingDeleteId !== id) {
    pendingDeleteId = id;
    renderAdminItems();
    toast('Toque em "Confirmar apagar?" para apagar o item.');
    setTimeout(() => { if (pendingDeleteId === id) { pendingDeleteId = null; renderAdminItems(); } }, 6000);
    return;
  }
  pendingDeleteId = null;
  try {
    const data = await api(`/api/admin/items/${id}`, { method: 'DELETE' });
    items = data.items;
    cart.delete(id);
    renderCategories(); renderItems(); renderAdminItems(); updateCartBar();
    toast('Item apagado.');
  } catch (error) { toast(error.message); }
}

$('tabMenu').addEventListener('click', () => showView(false));
$('tabAdmin').addEventListener('click', () => showView(true));
$('search').addEventListener('input', renderItems);
$('cartBar').addEventListener('click', () => { renderCheckout(); $('checkout').classList.remove('hidden'); });
$('closeCheckout').addEventListener('click', () => $('checkout').classList.add('hidden'));
$('checkout').addEventListener('click', (event) => { if (event.target === $('checkout')) $('checkout').classList.add('hidden'); });
$('closeVariant').addEventListener('click', () => $('variantModal').classList.add('hidden'));
$('doneVariant').addEventListener('click', () => $('variantModal').classList.add('hidden'));
$('variantModal').addEventListener('click', (event) => { if (event.target === $('variantModal')) $('variantModal').classList.add('hidden'); });
$('fulfillment').addEventListener('change', renderCheckout);
$('customerNeighborhood').addEventListener('change', renderCheckout);
$('cancelEdit').addEventListener('click', resetItemForm);

$('checkoutForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const entries = cartEntries();
  if (!entries.length) return toast('Adicione pelo menos um item ao pedido.');
  let whatsapp = String(settings.whatsapp || '').replace(/\D/g, '');
  if (!whatsapp) return toast('A loja ainda não configurou o WhatsApp na aba Gerenciar.');
  if (whatsapp.length === 10 || whatsapp.length === 11) whatsapp = `55${whatsapp}`;

  if ($('fulfillment').value === 'Entrega' && deliveryZones().length > 0 && !$('customerNeighborhood').value) {
    return toast('Selecione o bairro da entrega.');
  }
  const { subtotal, delivery, total, zone, deliveryUnknown } = totals();
  const lines = [
    `Olá, ${settings.store_name}! Quero fazer um pedido:`,
    '',
    ...entries.map(({ item, qty }) => `${qty}× ${item.name} — ${money(item.price_cents * qty)}`),
    '',
    `Subtotal: ${money(subtotal)}`,
    `Entrega: ${deliveryUnknown ? 'a consultar (bairro não listado)' : (delivery ? money(delivery) : 'Grátis / retirada')}`,
    `Total: ${money(total)}`,
    '',
    `Nome: ${$('customerName').value.trim()}`,
    `${$('fulfillment').value}${$('fulfillment').value === 'Entrega' ? `: ${$('customerAddress').value.trim()}` : ''}`,
    ...($('fulfillment').value === 'Entrega' && deliveryZones().length > 0
      ? [`Bairro: ${zone ? zone.name : 'Outro bairro (consultar taxa)'}`] : []),
    `Pagamento: ${$('payment').value}`,
  ];
  if ($('payment').value === 'Pix' && settings.pix_key) lines.push(`Chave Pix da loja: ${settings.pix_key}`);
  if ($('notes').value.trim()) lines.push(`Observações: ${$('notes').value.trim()}`);

  window.open(`https://wa.me/${whatsapp}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank');
});

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password: $('adminPassword').value }),
    });
    $('adminPassword').value = '';
    await checkAdmin();
    toast('Login feito. Agora você pode gerenciar o cardápio.');
  } catch (error) { toast(error.message); }
});

$('logout').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST', body: '{}' }).catch(() => {});
  await checkAdmin();
});

$('settingsForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const data = await api('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        store_name: $('setStoreName').value,
        whatsapp: $('setWhatsapp').value,
        delivery_fee_cents: parsePriceToCents($('setDeliveryFee').value || '0'),
        delivery_zones: $('setDeliveryZones').value.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
          const match = line.match(/^(.+?)\s*[=:]\s*([\d.,]+)$/);
          if (!match) throw new Error(`Linha de bairro inválida: "${line}". Use: Bairro = 5,00`);
          return { name: match[1].trim(), fee_cents: parsePriceToCents(match[2]) };
        }),
        pix_key: $('setPixKey').value,
      }),
    });
    settings = data.settings;
    await loadMenu();
    toast('Dados da loja salvos.');
  } catch (error) { toast(error.message); }
});

$('itemForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const id = $('itemId').value;
    const data = await api(id ? `/api/admin/items/${id}` : '/api/admin/items', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({
        name: $('itemName').value,
        category: $('itemCategory').value,
        price_cents: parsePriceToCents($('itemPrice').value),
        image_url: $('itemImage').value,
        description: $('itemDescription').value,
        available: $('itemAvailable').checked,
      }),
    });
    items = data.items;
    resetItemForm();
    renderCategories(); renderItems(); renderAdminItems();
    toast(id ? 'Item atualizado.' : 'Item adicionado ao cardápio.');
  } catch (error) { toast(error.message); }
});

loadMenu().catch((error) => toast(error.message));
