// Shared by server layout (inline script) and client theme helpers — no 'use client'.
export const THEME_KEY = 'msh-theme'

/**
 * Inline script (runs before paint) — applies saved theme or system preference, no flash.
 * 供其他網站嵌入：?embed=1 隱藏頁首、頁尾與返回連結；?theme=dark|light 跟隨外層網站，不儲存。
 */
export const themeInitScript = `(function(){try{var d=document.documentElement,q=new URLSearchParams(location.search);d.classList.toggle('embed',q.get('embed')==='1');var t=q.get('theme');if(t!=='light'&&t!=='dark'){try{t=localStorage.getItem('${THEME_KEY}')}catch(e){}}if(t!=='light'&&t!=='dark'){t=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}d.classList.toggle('dark',t==='dark');d.style.colorScheme=t}catch(e){}})();`

