import { createRoot } from 'react-dom/client';
import Panels from './Panels';

// React 只挂载外围台账面板；放映核心与样式由 boot-projector.ts 无框架引导。
const el = document.getElementById('react-panels');
if (el) createRoot(el).render(<Panels />);
