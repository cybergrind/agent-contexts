// ==UserScript==
// @name         Reddit YouTube Embed Links
// @namespace    http://tampermonkey.net/
// @version      2026-12-09.1
// @description  Add clickable full YouTube links below embedded YouTube videos on Reddit.
// @author       You
// @match        https://reddit.com/*
// @match        https://www.reddit.com/*
// @match        https://new.reddit.com/*
// @match        https://old.reddit.com/*
// @match        https://sh.reddit.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=reddit.com
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==

(function() {
    'use strict';

    const LINK_CLASS = 'tm-youtube-embed-link';
    const PROCESSED_ATTR = 'data-tm-youtube-link-added';
    const VERSION = '2026-12-09.1';
    const LINK_SELECTOR = `.${LINK_CLASS}`;
    const OBSERVED_ROOTS = new WeakSet();
    const YOUTUBE_URL_RE = /(?:https?:)?\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)\/[^\s"'<>\\]+/gi;
    const CANDIDATE_ATTRIBUTES = new Set([
        'src',
        'html',
        'content-href',
        'data-src',
        'data-lazy-src',
        'data-embed-url',
        'srcdoc',
        'videoid',
        'video-id',
        'data-videoid',
        'data-video-id',
    ]);
    const URL_ATTRIBUTES = new Set([
        'src',
        'href',
        'html',
        'content-href',
        'data-src',
        'data-lazy-src',
        'data-embed-url',
        'data-url',
        'data-href',
        'srcdoc',
    ]);

    let observer;
    let entityDecoder;
    let scanQueued = false;
    const pendingRoots = new Set();
    const debugWindow = typeof unsafeWindow === 'object' ? unsafeWindow : window;

    debugWindow.redditYoutubeEmbedLinksVersion = VERSION;
    document.getElementById('tm-youtube-embed-link-panel')?.remove();

    function toYoutubeWatchUrl(rawUrl) {
        if (!rawUrl) {
            return null;
        }

        let url;
        const cleanedUrl = cleanUrlText(rawUrl);

        try {
            url = new URL(cleanedUrl, window.location.href);
        } catch {
            return null;
        }

        if (/(\.|^)youtu\.be$/i.test(url.hostname)) {
            return buildWatchUrl(url.pathname.split('/').filter(Boolean)[0], url);
        }

        if (!/(^|\.)youtube(-nocookie)?\.com$/i.test(url.hostname)) {
            return null;
        }

        const pathParts = url.pathname.split('/').filter(Boolean);
        const videoId = getVideoId(url, pathParts);

        if (videoId === 'videoseries') {
            const list = url.searchParams.get('list');
            return list ? `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}` : null;
        }

        return buildWatchUrl(videoId, url);
    }

    function cleanUrlText(value) {
        let cleaned = String(value)
            .trim()
            .replace(/&amp;/g, '&')
            .replace(/\\u0026/g, '&')
            .replace(/\\\//g, '/')
            .replace(/^['"]|['"]$/g, '');

        cleaned = decodeHtmlEntities(cleaned);

        try {
            cleaned = decodeURIComponent(cleaned);
        } catch {
            // Some Reddit attributes contain regular query strings with bare % characters.
        }

        return cleaned;
    }

    function decodeHtmlEntities(value) {
        entityDecoder ||= document.createElement('textarea');
        entityDecoder.innerHTML = value;
        return entityDecoder.value;
    }

    function getVideoId(url, pathParts) {
        const watchId = url.searchParams.get('v');
        if (watchId) {
            return watchId;
        }

        const embedIndex = pathParts.indexOf('embed');
        if (embedIndex !== -1) {
            return pathParts[embedIndex + 1];
        }

        if (['shorts', 'live'].includes(pathParts[0])) {
            return pathParts[1];
        }

        return null;
    }

    function buildWatchUrl(videoId, sourceUrl) {
        if (!videoId) {
            return null;
        }

        const watchUrl = new URL('https://www.youtube.com/watch');

        watchUrl.searchParams.set('v', videoId);

        const list = sourceUrl.searchParams.get('list');
        if (list) {
            watchUrl.searchParams.set('list', list);
        }

        const start = sourceUrl.searchParams.get('start') || sourceUrl.searchParams.get('t');
        if (start) {
            watchUrl.searchParams.set('t', start);
        }

        return watchUrl.toString();
    }

    function urlsFromText(text) {
        const cleanedText = cleanUrlText(text);
        const urls = cleanedText.match(YOUTUBE_URL_RE) || [];

        return urls.map((url) => (url.startsWith('//') ? `https:${url}` : url));
    }

    function getYoutubeUrlFromElement(element) {
        const directVideoId = element.getAttribute('videoid')
            || element.getAttribute('video-id')
            || element.getAttribute('data-videoid')
            || element.getAttribute('data-video-id');

        if (directVideoId) {
            return buildWatchUrl(directVideoId, new URL(window.location.href));
        }

        for (const value of getCandidateValues(element)) {
            const directUrl = toYoutubeWatchUrl(value);
            if (directUrl) {
                return directUrl;
            }

            for (const foundUrl of urlsFromText(value)) {
                const youtubeUrl = toYoutubeWatchUrl(foundUrl);
                if (youtubeUrl) {
                    return youtubeUrl;
                }
            }
        }

        return null;
    }

    function getCandidateValues(element) {
        const values = [];

        for (const attr of Array.from(element.attributes || [])) {
            if (URL_ATTRIBUTES.has(attr.name.toLowerCase()) || /youtu(?:\.be|be)/i.test(attr.value)) {
                values.push(attr.value);
            }
        }

        return values;
    }

    function isCandidateElement(element) {
        if (element.matches?.(`${LINK_SELECTOR}, ${LINK_SELECTOR} *, a, link, script`)) {
            return false;
        }

        if (element.matches?.('iframe, embed, object, shreddit-post, shreddit-embed, lite-youtube')) {
            return true;
        }

        return Array.from(element.attributes || []).some((attr) => {
            const attrName = attr.name.toLowerCase();
            return CANDIDATE_ATTRIBUTES.has(attrName) && /youtu(?:\.be|be)/i.test(attr.value);
        });
    }

    function createLink(youtubeUrl) {
        const link = document.createElement('a');
        link.className = LINK_CLASS;
        link.setAttribute(PROCESSED_ATTR, 'true');
        link.dataset.youtubeUrl = youtubeUrl;
        link.href = youtubeUrl;
        link.textContent = youtubeUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        setStyles(link, {
            display: 'block',
            margin: '6px 0 12px',
            padding: '2px 0',
            background: 'transparent',
            color: '#0079d3',
            fontSize: '13px',
            fontWeight: '500',
            lineHeight: '1.4',
            overflowWrap: 'anywhere',
            border: '0',
            boxSizing: 'border-box',
            pointerEvents: 'auto',
            // Feed cards put an absolutely positioned "open post" overlay over the card;
            // lift the link above it so the click actually lands on the link.
            position: 'relative',
            zIndex: '100',
            cursor: 'pointer',
        });

        return link;
    }

    function findOurLink(event) {
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
        return path.find((node) => node instanceof HTMLElement && node.matches?.(LINK_SELECTOR)) || null;
    }

    function handleLinkClick(event) {
        const link = findOurLink(event);
        if (!link) {
            return;
        }

        // Keep Reddit's post-card click handlers from turning this into a post navigation.
        event.stopImmediatePropagation();
        event.stopPropagation();

        const url = link.dataset.youtubeUrl || link.href;
        const isPlainLeftClick = event.type === 'click'
            && event.button === 0
            && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

        if (isPlainLeftClick) {
            event.preventDefault();
            window.open(url, '_blank', 'noopener,noreferrer');
        }
        // Middle/modified clicks: let the browser's native anchor behavior handle it.
    }

    // Capture phase on window runs before Reddit's document/element listeners.
    window.addEventListener('click', handleLinkClick, true);
    window.addEventListener('auxclick', handleLinkClick, true);

    function getInsertionTarget(element) {
        const currentRoot = element.getRootNode();
        let target = element;

        if (isShadowRoot(currentRoot)
            && currentRoot.host instanceof HTMLElement
            && !isEmbedHost(element)
            && !isRedditPost(element)) {
            target = currentRoot.host;
        }

        const postEmbed = isRedditPost(target) ? findEmbedInside(target) : null;
        target = postEmbed || target.closest?.('shreddit-embed, lite-youtube') || target;

        const post = target.closest?.('shreddit-post, article, [data-testid="post-container"], [data-testid="post-content"]');
        let mediaWrapper = target;

        for (let node = target; node && node !== post && node !== document.body; node = node.parentElement) {
            const style = window.getComputedStyle(node);
            const clipsContent = /hidden|clip/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`);
            const looksLikeMediaWrapper = node.matches?.('shreddit-async-loader, shreddit-aspect-ratio, shreddit-embed, lite-youtube, iframe')
                || /overflow-hidden|bg-black|aspect|embed|media|video|iframe|player/i.test(`${node.className} ${node.id}`);

            if (clipsContent || looksLikeMediaWrapper) {
                mediaWrapper = node;
            }
        }

        return mediaWrapper;
    }

    function findEmbedInside(element) {
        return element.querySelector?.('shreddit-embed, lite-youtube')
            || element.shadowRoot?.querySelector?.('shreddit-embed, lite-youtube')
            || null;
    }

    function isShadowRoot(root) {
        return root?.nodeType === Node.DOCUMENT_FRAGMENT_NODE && root.host instanceof HTMLElement;
    }

    function isEmbedHost(element) {
        return element.matches?.('shreddit-embed, lite-youtube');
    }

    function isRedditPost(element) {
        return element.matches?.('shreddit-post');
    }

    function addLinkForElement(element) {
        if (!isCandidateElement(element)) {
            return;
        }

        const target = getInsertionTarget(element);
        if (target.getAttribute(PROCESSED_ATTR) === 'true') {
            return;
        }

        const youtubeUrl = getYoutubeUrlFromElement(element);
        if (!youtubeUrl) {
            return;
        }

        const next = target.nextElementSibling;

        if (hasExistingLink(target, youtubeUrl)) {
            target.setAttribute(PROCESSED_ATTR, 'true');
            return;
        }

        target.setAttribute(PROCESSED_ATTR, 'true');
        insertLinkAfterTarget(target, youtubeUrl);
        console.info('[Reddit YouTube Embed Links] Added link:', youtubeUrl);
    }

    function setStyles(element, styles) {
        for (const [property, value] of Object.entries(styles)) {
            element.style.setProperty(kebabCase(property), value, 'important');
        }
    }

    function kebabCase(property) {
        return property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    }

    function insertLinkAfterTarget(target, youtubeUrl) {
        const link = createLink(youtubeUrl);
        target.insertAdjacentElement('afterend', link);
    }

    function hasVisibleRect(element) {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function hasExistingLink(target, youtubeUrl) {
        const previous = target.previousElementSibling;
        const next = target.nextElementSibling;

        return [previous, next].some((element) => (
            element?.matches?.(LINK_SELECTOR) && element.dataset.youtubeUrl === youtubeUrl
        ));
    }

    function scan(root = document) {
        for (const scanRoot of getRoots(root)) {
            const candidates = scanRoot.matches?.('*') ? [scanRoot] : [];
            candidates.push(...Array.from(scanRoot.querySelectorAll?.('*') || []));
            candidates.forEach(addLinkForElement);
        }
    }

    function getRoots(root = document) {
        const roots = [root];

        for (let i = 0; i < roots.length; i++) {
            const currentRoot = roots[i];
            for (const shadowRoot of findShadowRoots(currentRoot)) {
                if (!roots.includes(shadowRoot)) {
                    roots.push(shadowRoot);
                }
            }
        }

        roots.forEach((shadowRoot) => {
            observeRoot(shadowRoot);
        });

        return roots;
    }

    function findShadowRoots(root) {
        const elements = root.matches?.('*') ? [root] : [];
        elements.push(...Array.from(root.querySelectorAll?.('*') || []));

        return elements
            .map((element) => element.shadowRoot)
            .filter(Boolean);
    }

    function observeRoot(root) {
        if (!observer || OBSERVED_ROOTS.has(root)) {
            return;
        }

        observer.observe(root, {
            attributes: true,
            attributeFilter: Array.from(URL_ATTRIBUTES),
            childList: true,
            subtree: true,
        });
        OBSERVED_ROOTS.add(root);
    }

    debugWindow.redditYoutubeEmbedLinksDebug = function() {
        const roots = getRoots(document);
        const candidates = roots.flatMap((root) => {
            const elements = Array.from(root.querySelectorAll?.('*') || []);
            return elements
                .filter(isCandidateElement)
                .map((element) => ({
                    tag: element.tagName?.toLowerCase(),
                    url: getYoutubeUrlFromElement(element),
                    attrs: getCandidateValues(element),
                    root: isShadowRoot(element.getRootNode()) ? element.getRootNode().host.tagName.toLowerCase() : 'document',
                    processed: element.getAttribute(PROCESSED_ATTR),
                }));
        });
        const links = roots
            .flatMap((root) => Array.from(root.querySelectorAll?.(LINK_SELECTOR) || []))
            .map((link) => ({
                href: link.href,
                rect: link.getBoundingClientRect().toJSON?.() || {
                    x: link.getBoundingClientRect().x,
                    y: link.getBoundingClientRect().y,
                    width: link.getBoundingClientRect().width,
                    height: link.getBoundingClientRect().height,
                },
                visible: hasVisibleRect(link),
                root: isShadowRoot(link.getRootNode()) ? link.getRootNode().host.tagName.toLowerCase() : 'document',
            }));

        return {
            version: VERSION,
            rootCount: roots.length,
            candidateCount: candidates.length,
            candidates,
            links,
        };
    };

    function scheduleScan(root) {
        pendingRoots.add(root || document);

        if (scanQueued) {
            return;
        }

        scanQueued = true;
        window.requestAnimationFrame(() => {
            scanQueued = false;

            for (const pendingRoot of Array.from(pendingRoots)) {
                pendingRoots.delete(pendingRoot);
                scan(pendingRoot);
            }
        });
    }

    observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            if (mutation.type === 'attributes' && mutation.target instanceof HTMLElement) {
                scheduleScan(mutation.target);
            }

            for (const node of mutation.addedNodes) {
                if (node instanceof HTMLElement) {
                    scheduleScan(node);
                }
            }
        }
    });

    observeRoot(document.documentElement);
    scheduleScan(document);
    console.info(`[Reddit YouTube Embed Links] Loaded ${VERSION}`);
})();
