// 全域常數與角色／設定（崇元福利社智慧核）
export const APP_VERSION = '1.6.4';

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

export const ROLE_LABEL = {
  admin: { text: '管理者', cls: 'badge-danger' },
  pos: { text: 'POS 收銀員', cls: 'badge-primary' },
  warehouse: { text: '倉管 / 進貨', cls: 'badge-warning' },
  staff: { text: '一般人員', cls: 'badge-secondary' }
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
  admin: { pages: ['pos', 'admin'], adminTabs: ['overview', 'products', 'purchases', 'sales', 'adjustments', 'terminals', 'users'] },
  warehouse: { pages: ['pos', 'admin'], adminTabs: ['products', 'purchases', 'adjustments'] },
  pos: { pages: ['pos'], adminTabs: [] },
  staff: { pages: ['pos'], adminTabs: [] }
};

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
    code: 'POS-1', name: '一號收銀台', operatorName: 'pos1', role: 'pos', active: true, note: '入口主櫃台',
    permissions: { checkout: true, editPrice: false, purchase: false, stocktake: false, viewProfit: false, manageStaff: false }
  },
  {
    code: 'POS-2', name: '二號收銀台', operatorName: 'pos2', role: 'pos', active: true, note: '法會／年貨機動台',
    permissions: { checkout: true, editPrice: false, purchase: false, stocktake: false, viewProfit: false, manageStaff: false }
  },
  {
    code: 'WH-1', name: '倉管進貨端', operatorName: '倉管組', role: 'warehouse', active: true, note: '負責進貨與盤點',
    permissions: { checkout: false, editPrice: false, purchase: true, stocktake: true, viewProfit: false, manageStaff: false }
  }
];
