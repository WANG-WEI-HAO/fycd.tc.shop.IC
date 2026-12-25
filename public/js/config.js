// 全域常數與角色／設定（崇元福利社智慧核）
export const APP_VERSION = '1.24.14';

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyCb6Fb0bOPXVUFFaZ9zG5uGbRrVycMvhd8",
  authDomain: "fycd-tc-shop-ic.firebaseapp.com",
  projectId: "fycd-tc-shop-ic",
  storageBucket: "fycd-tc-shop-ic.firebasestorage.app",
  messagingSenderId: "981794807454",
  appId: "1:981794807454:web:64929d9ca42ee56f78e58f"
};

export const RECAPTCHA_SITE_KEY = '6LffUUwuAAAAAJcfB5dp8wdwsVCd0vOzSXRiW1mW';
export const PRODUCTS_CACHE_KEY = 'fycd_products_cache_v1';
export const BOOTSTRAP_ADMIN_EMAILS = ['wayne0909133601@gmail.com', 'fycd.tc.shop@gmail.com'];

export const ROLE_ORDER = ['admin', 'accountant', 'warehouse', 'pos', 'staff'];

export const ROLE_LABEL = {
  admin:      { text: '管理者',     cls: 'badge-danger' },
  accountant: { text: '財務 / 會計', cls: 'badge-info' },
  warehouse:  { text: '倉管 / 進貨', cls: 'badge-warning' },
  pos:        { text: 'POS 收銀員', cls: 'badge-primary' },
  staff:      { text: '機動志工',   cls: 'badge-secondary' }
};

export const USER_EXTRA_PERM_LABEL = {
  checkout:     '支援 POS 收銀',
  editPrice:    '改價／折扣／記帳',
  allowReturn:  '辦理銷售退貨',
  designLabels: '儲存雲端條碼範本'
};

export const PERM_LABEL = {
  checkout: '結帳',
  editPrice: '改價',
  purchase: '進貨',
  stocktake: '盤點',
  viewProfit: '毛利',
  manageStaff: '人員'
};

export const ROLE_ACCESS = {
  admin:      { pos: true,  admin: true,  tabs: ['overview', 'products', 'purchases', 'sales', 'inventory', 'staff'] },
  accountant: { pos: false, admin: true,  tabs: ['overview', 'products', 'purchases', 'sales', 'inventory'] },
  warehouse:  { pos: false, admin: true,  tabs: ['products', 'purchases', 'inventory'] },
  pos:        { pos: true,  admin: false, tabs: [] },
  staff:      { pos: true,  admin: false, tabs: [] }
};

export function normalizeRoles(rolesInput, fallbackRole = 'staff') {
  const raw = Array.isArray(rolesInput)
    ? rolesInput
    : (typeof rolesInput === 'string' && rolesInput ? [rolesInput] : []);
  const valid = ROLE_ORDER.filter(r => raw.includes(r));
  if (!valid.length) {
    const fb = ROLE_ORDER.includes(fallbackRole) ? fallbackRole : 'staff';
    return { role: fb, roles: [fb] };
  }
  return { role: valid[0], roles: valid };
}

export function getProfileRoles(profile) {
  if (!profile) return ['staff'];
  if (Array.isArray(profile.roles) && profile.roles.length) {
    return normalizeRoles(profile.roles, profile.role || 'staff').roles;
  }
  return normalizeRoles([profile.role || 'staff']).roles;
}

export function formatProfileRolesText(profile) {
  return getProfileRoles(profile)
    .map(r => ROLE_LABEL[r]?.text || r)
    .join(' + ');
}

export function profileHasRole(profile, roleCode) {
  return getProfileRoles(profile).includes(roleCode);
}

export function profileHasPerm(profile, permKey) {
  if (!profile) return false;
  if (profileHasRole(profile, 'admin')) return true;
  return Boolean(profile.permissions && profile.permissions[permKey] === true);
}

export function sanitizeUserPermissions(rawPerms) {
  if (!rawPerms || typeof rawPerms !== 'object') return {};
  const out = {};
  for (const k of Object.keys(USER_EXTRA_PERM_LABEL)) {
    if (rawPerms[k] === true) out[k] = true;
  }
  return out;
}

export function computeEffectiveAccess(profile) {
  const roles = getProfileRoles(profile);
  const isAdmin = roles.includes('admin');
  const isAccountant = isAdmin || roles.includes('accountant');
  const canManageStock = isAdmin || roles.includes('warehouse');
  const canPos = isAdmin || roles.includes('pos') || roles.includes('staff') || profileHasPerm(profile, 'checkout');
  const canDiscountOrCredit = isAdmin || roles.includes('pos') || profileHasPerm(profile, 'editPrice');
  const canProcessReturn = isAdmin || profileHasPerm(profile, 'allowReturn');
  const canDesignLabels = isAdmin || roles.includes('warehouse') || profileHasPerm(profile, 'designLabels');

  const tabSet = new Set();
  for (const r of roles) {
    const def = ROLE_ACCESS[r];
    if (def?.tabs) def.tabs.forEach(t => tabSet.add(t));
  }
  if (canProcessReturn && !isAdmin && !isAccountant) {
    tabSet.add('sales');
  }
  const orderedTabs = ['overview', 'products', 'purchases', 'sales', 'inventory', 'staff'].filter(t => tabSet.has(t));
  return {
    roles,
    primaryRole: roles[0],
    pos: canPos,
    admin: orderedTabs.length > 0,
    tabs: orderedTabs,
    isAdmin,
    isAccountant,
    canAuditFinance: isAccountant,
    canManageStock,
    canDiscountOrCredit,
    canProcessReturn,
    canDesignLabels
  };
}

export const DEMO_PRODUCTS = [
  { barcode: '4710010001012', name: '顧家素食高麗菜水餃（包）', category: '冷凍熟食', supplier: '顧家食品', cost: 115, price: 150, stock: 24, lowStock: 6, active: true },
  { barcode: '4710010001029', name: '顧家素食玉米水餃（包）', category: '冷凍熟食', supplier: '顧家食品', cost: 120, price: 155, stock: 5, lowStock: 6, active: true },
  { barcode: '4710088123456', name: '冷泡高山烏龍茶 600ml', category: '飲料', supplier: '崇元茶行', cost: 18, price: 30, stock: 42, lowStock: 10, active: true },
  { barcode: '4710088123463', name: '無糖微氣泡檸檬水', category: '飲料', supplier: '崇元茶行', cost: 16, price: 28, stock: 30, lowStock: 8, active: true },
  { barcode: '4710099200111', name: '手工堅果能量酥（盒）', category: '乾糧零食', supplier: '德豐食品', cost: 95, price: 135, stock: 14, lowStock: 5, active: true },
  { barcode: '4710099200128', name: '低糖黑芝麻軟糖', category: '乾糧零食', supplier: '德豐食品', cost: 55, price: 85, stock: 3, lowStock: 5, active: true },
  { barcode: '4710123300055', name: '環保無漂白抽取式衛生紙', category: '日用品', supplier: '福德生活館', cost: 88, price: 115, stock: 18, lowStock: 6, active: true },
  { barcode: '4710555400018', name: '福氣滿滿素食年貨禮盒', category: '年貨禮盒', supplier: '德豐食品', cost: 340, price: 480, stock: 8, lowStock: 3, active: true }
];

export const DEMO_TERMINALS = [
  {
    code: 'ADMIN', name: '總管理端', operatorName: '管理員', role: 'admin', active: true, note: '完整後台權限',
    permissions: { checkout: true, editPrice: true, purchase: true, stocktake: true, viewProfit: true, manageStaff: true }
  },
  {
    code: 'POS-1', name: '一號收銀台', operatorName: 'pos1', role: 'pos', active: true, note: '入口主櫃台（專職收銀）',
    permissions: { checkout: true, editPrice: true, purchase: false, stocktake: false, viewProfit: false, manageStaff: false }
  },
  {
    code: 'POS-2', name: '二號收銀台', operatorName: '機動志工', role: 'staff', active: true, note: '法會／年貨機動台（原價收銀）',
    permissions: { checkout: true, editPrice: false, purchase: false, stocktake: false, viewProfit: false, manageStaff: false }
  },
  {
    code: 'WH-1', name: '倉管進貨端', operatorName: '倉管組', role: 'warehouse', active: true, note: '負責進貨、盤點與條碼範本',
    permissions: { checkout: false, editPrice: false, purchase: true, stocktake: true, viewProfit: false, manageStaff: false }
  },
  {
    code: 'FIN-1', name: '財務會計端', operatorName: '財務組', role: 'accountant', active: true, note: '應收應付核銷、日結與報表稽核',
    permissions: { checkout: false, editPrice: false, purchase: false, stocktake: false, viewProfit: true, manageStaff: false }
  }
];
