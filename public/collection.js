// Parse query parameters
const params = new URLSearchParams(window.location.search);
const username = params.get('u');
const alias = params.get('a');
const forceGate = params.get('gate') === '1';

// DOM elements
const gatewayContainer = document.getElementById('password-gateway');
const collectionContainer = document.getElementById('collection-display');
const loadingContainer = document.getElementById('viewer-loading');

const gatewayError = document.getElementById('gateway-error');
const gatewayPasswordInput = document.getElementById('gateway-password');
const gatewayForm = document.getElementById('gateway-form');

const collectionTitle = document.getElementById('collection-title');
const collectionAuthor = document.getElementById('collection-author');
const linksGrid = document.getElementById('links-grid');

// Helper: Show/Hide Elements
function showElement(el) { el.classList.remove('hidden'); }
function hideElement(el) { el.classList.add('hidden'); }

// LocalStorage safe wrapper
function getStoredToken() {
  try {
    return localStorage.getItem('token');
  } catch (e) {
    return null;
  }
}

// Initializer
async function init() {
  if (!username || !alias) {
    showErrorState('Invalid URL arguments.');
    return;
  }

  try {
    const token = getStoredToken();
    const headers = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(`/api/collections/details?username=${encodeURIComponent(username)}&alias=${encodeURIComponent(alias)}`, {
      headers
    });

    if (response.status === 401) {
      showErrorState('This link is private.');
      return;
    }

    if (response.status === 404) {
      showErrorState('This link does not exist or has been removed.');
      return;
    }

    if (!response.ok) {
      showErrorState('Something went wrong. Please try again shortly.');
      return;
    }

    const details = await response.json();

    if (details.access === 'password') {
      // Load password form gate
      hideElement(loadingContainer);
      showElement(gatewayContainer);
      document.getElementById('gateway-title').textContent = details.type === 'collection' ? 'Protected Collection' : 'Protected Link';
    } else {
      // Render collection or single redirect
      handleRender(details);
    }
  } catch (err) {
    console.error('Initialization error:', err);
    showErrorState('Could not establish connection to the server.');
  }
}

// Render Handler
function handleRender(data) {
  hideElement(loadingContainer);
  hideElement(gatewayContainer);

  if (data.type === 'single') {
    // Perform standard redirect
    window.location.href = data.longUrl;
  } else {
    // Populate collection items
    collectionTitle.textContent = alias.charAt(0).toUpperCase() + alias.slice(1);
    collectionAuthor.textContent = `@${data.username}`;

    linksGrid.innerHTML = '';
    if (data.links && data.links.length > 0) {
      data.links.forEach(link => {
        const item = document.createElement('a');
        item.className = 'link-item animate-fade-in';
        item.href = link.url;
        item.target = '_blank';
        item.rel = 'noopener noreferrer';

        // Select an icon based on URL type
        let iconClass = 'fa-solid fa-link';
        const urlStr = link.url.toLowerCase();
        if (urlStr.includes('youtube.com') || urlStr.includes('youtu.be')) {
          iconClass = 'fa-brands fa-youtube';
        } else if (urlStr.includes('instagram.com')) {
          iconClass = 'fa-brands fa-instagram';
        } else if (urlStr.includes('github.com')) {
          iconClass = 'fa-brands fa-github';
        } else if (urlStr.includes('pinterest.com')) {
          iconClass = 'fa-brands fa-pinterest';
        } else if (urlStr.includes('drive.google.com')) {
          iconClass = 'fa-brands fa-google-drive';
        } else if (urlStr.includes('twitter.com') || urlStr.includes('x.com')) {
          iconClass = 'fa-brands fa-x-twitter';
        }

        item.innerHTML = `
          <div class="link-icon-box">
            <i class="${iconClass}"></i>
          </div>
          <div class="link-title">${escapeHTML(link.title)}</div>
          <div class="link-arrow">
            <i class="fa-solid fa-arrow-up-right-from-square"></i>
          </div>
        `;
        linksGrid.appendChild(item);
      });
    } else {
      linksGrid.innerHTML = '<div class="empty-state"><p>This collection has no links.</p></div>';
    }

    showElement(collectionContainer);
  }
}

// Submit password checking gate
async function submitPassword(event) {
  event.preventDefault();
  hideElement(gatewayError);

  const password = gatewayPasswordInput.value;
  if (!password) return;

  const submitBtn = gatewayForm.querySelector('button[type="submit"]');
  const btnText = submitBtn.querySelector('.btn-text');
  const btnSpinner = submitBtn.querySelector('.btn-spinner');

  btnText.classList.add('hidden');
  showElement(btnSpinner);
  submitBtn.disabled = true;

  try {
    const response = await fetch('/api/collections/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        username,
        alias,
        password
      })
    });

    if (response.status === 401) {
      showGatewayError('Incorrect password. Please try again.');
      return;
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After') || 900;
      const minutes = Math.ceil(retryAfter / 60);
      showGatewayError(`Too many attempts. Locked out. Try again in ${minutes} minutes.`);
      return;
    }

    if (!response.ok) {
      showGatewayError('Server error. Please try again shortly.');
      return;
    }

    const data = await response.json();
    if (data.redirect) {
      window.location.href = data.redirect;
    } else {
      // It's a collections list
      handleRender({
        type: 'collection',
        username,
        links: data.links
      });
    }
  } catch (err) {
    console.error('Verification error:', err);
    showGatewayError('Connection failed.');
  } finally {
    btnText.classList.remove('hidden');
    hideElement(btnSpinner);
    submitBtn.disabled = false;
  }
}

// Error state display helpers
function showErrorState(msg) {
  hideElement(loadingContainer);
  hideElement(gatewayContainer);
  hideElement(collectionContainer);

  const container = document.querySelector('.app-container');
  const errCard = document.createElement('div');
  errCard.className = 'card auth-card animate-slide-up';
  errCard.innerHTML = `
    <div class="brand">
      <div class="brand-logo" style="background-color: #2b0c0c; color: #ff6b6b; border-color: #551414;">
        <i class="fa-solid fa-triangle-exclamation"></i>
      </div>
      <h1>Access Error</h1>
      <p style="margin-top: 10px; color: var(--color-text-secondary);">${escapeHTML(msg)}</p>
    </div>
    <a href="/" class="btn btn-primary btn-block" style="margin-top: 20px; text-decoration: none; display: flex; align-items: center; justify-content: center;">
      Return Home
    </a>
  `;
  container.appendChild(errCard);
}

function showGatewayError(msg) {
  gatewayError.textContent = msg;
  showElement(gatewayError);
}

function escapeHTML(str) {
  return str.replace(/[&<>'"]/g, 
    tag => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;'
    }[tag] || tag)
  );
}

// Start
init();
