// Safely access localStorage to prevent SecurityError in sandboxed environments
function safeGetItem(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch (e) {
    console.warn(`localStorage get failed for ${key}:`, e);
    return '';
  }
}

function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.warn(`localStorage set failed for ${key}:`, e);
  }
}

function safeRemoveItem(key) {
  try {
    localStorage.removeItem(key);
  } catch (e) {
    console.warn(`localStorage remove failed for ${key}:`, e);
  }
}

// Global App State
let token = safeGetItem('token');
let username = safeGetItem('username');
let urlsCache = [];

// DOM Elements
const authView = document.getElementById('auth-view');
const dashboardView = document.getElementById('dashboard-view');
const userDisplay = document.getElementById('user-display');
const loginForm = document.getElementById('login-form');
const signupForm = document.getElementById('signup-form');
const authError = document.getElementById('auth-error');
const shortenError = document.getElementById('shorten-error');
const shortenSuccess = document.getElementById('shorten-success');
const linksContainer = document.getElementById('links-container');
const linksLoading = document.getElementById('links-loading');
const linksEmpty = document.getElementById('links-empty');
const linksTableWrapper = document.getElementById('links-table-wrapper');
const linksList = document.getElementById('links-list');
const refreshIcon = document.getElementById('refresh-icon');

// Form dynamic group selectors
const linkTypeSelect = document.getElementById('link-type');
const singleLinkGroup = document.getElementById('single-link-group');
const collectionLinksBuilder = document.getElementById('collection-links-builder');
const bundleLinksList = document.getElementById('bundle-links-list');
const btnAddBundleLink = document.getElementById('btn-add-bundle-link');
const accessLevelSelect = document.getElementById('access-level');
const passwordInputGroup = document.getElementById('password-input-group');
const longUrlInput = document.getElementById('long-url');
const customAliasInput = document.getElementById('custom-alias');
const linkPasswordInput = document.getElementById('link-password');

// Initialize App State on Load & Attach Event Listeners
function init() {
  // Bind tab switch buttons
  document.getElementById('tab-login').addEventListener('click', () => switchAuthTab('login'));
  document.getElementById('tab-signup').addEventListener('click', () => switchAuthTab('signup'));

  // Bind forms
  loginForm.addEventListener('submit', handleLogin);
  signupForm.addEventListener('submit', handleSignup);
  document.getElementById('shorten-form').addEventListener('submit', handleShorten);

  // Bind logout & refresh
  document.getElementById('btn-logout').addEventListener('click', handleLogout);
  document.getElementById('btn-refresh').addEventListener('click', loadUrls);

  // Dynamic Type switching listener
  linkTypeSelect.addEventListener('change', handleTypeChange);

  // Dynamic Access switching listener
  accessLevelSelect.addEventListener('change', handleAccessChange);

  // Dynamic Bundle Link creator
  btnAddBundleLink.addEventListener('click', () => addBundleRow());

  // Event Delegation for Table Actions (Copy & Delete)
  linksList.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('.btn-iconCopy');
    if (copyBtn) {
      const targetUrl = copyBtn.getAttribute('data-url');
      copyToClipboard(targetUrl, copyBtn);
      return;
    }

    const deleteBtn = e.target.closest('.btn-iconDelete');
    if (deleteBtn) {
      const targetId = deleteBtn.getAttribute('data-id');
      handleDeleteUrl(targetId);
      return;
    }
  });

  if (token) {
    showDashboard();
  } else {
    showAuth();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

// View Switching Functions
function showDashboard() {
  authView.classList.add('hidden');
  dashboardView.classList.remove('hidden');
  userDisplay.textContent = username || 'User';
  
  // Set default form structure
  handleTypeChange();
  handleAccessChange();
  
  loadUrls();
}

function showAuth() {
  dashboardView.classList.add('hidden');
  authView.classList.remove('hidden');
  clearErrors();
}

function clearErrors() {
  authError.classList.add('hidden');
  authError.textContent = '';
  shortenError.classList.add('hidden');
  shortenError.textContent = '';
  shortenSuccess.classList.add('hidden');
  shortenSuccess.textContent = '';
}

// Auth Tab Switcher
function switchAuthTab(tab) {
  clearErrors();
  const tabLogin = document.getElementById('tab-login');
  const tabSignup = document.getElementById('tab-signup');
  
  if (tab === 'login') {
    tabLogin.classList.add('active');
    tabSignup.classList.remove('active');
    loginForm.classList.add('active');
    signupForm.classList.remove('active');
  } else {
    tabLogin.classList.remove('active');
    tabSignup.classList.add('active');
    loginForm.classList.remove('active');
    signupForm.classList.add('active');
  }
}

// Form Dynamic Updates handlers
function handleTypeChange() {
  const type = linkTypeSelect.value;
  if (type === 'single') {
    singleLinkGroup.classList.remove('hidden');
    longUrlInput.setAttribute('required', 'required');
    collectionLinksBuilder.classList.add('hidden');
    bundleLinksList.innerHTML = '';
  } else {
    singleLinkGroup.classList.add('hidden');
    longUrlInput.removeAttribute('required');
    collectionLinksBuilder.classList.remove('hidden');
    
    // Default add one blank row
    if (bundleLinksList.children.length === 0) {
      addBundleRow();
    }
  }
}

function handleAccessChange() {
  const access = accessLevelSelect.value;
  if (access === 'password') {
    passwordInputGroup.classList.remove('hidden');
    linkPasswordInput.setAttribute('required', 'required');
  } else {
    passwordInputGroup.classList.add('hidden');
    linkPasswordInput.removeAttribute('required');
    linkPasswordInput.value = '';
  }
}

// Add link curation input fields to links bundle editor (Limit 50)
function addBundleRow(title = '', url = '') {
  const rowCount = bundleLinksList.children.length;
  if (rowCount >= 50) {
    alert('Maximum 50 links allowed in a collection.');
    return;
  }

  const rowDiv = document.createElement('div');
  rowDiv.className = 'dynamic-link-row animate-fade-in';
  rowDiv.style.display = 'flex';
  rowDiv.style.gap = '10px';
  rowDiv.style.alignItems = 'center';
  rowDiv.style.marginTop = '8px';

  rowDiv.innerHTML = `
    <div class="input-wrapper flex-grow" style="flex: 2;">
      <i class="fa-regular fa-bookmark"></i>
      <input type="text" placeholder="Link Title (e.g. GitHub Profile)" class="bundle-link-title" value="${escapeHtml(title)}" required>
    </div>
    <div class="input-wrapper flex-grow" style="flex: 3;">
      <i class="fa-solid fa-link"></i>
      <input type="url" placeholder="https://..." class="bundle-link-url" value="${escapeHtml(url)}" required>
    </div>
    <button type="button" class="btn btn-outline btn-icon btn-sm btn-delete-row" title="Remove Link">
      <i class="fa-regular fa-trash-can" style="color: #ff6b6b;"></i>
    </button>
  `;

  // Row removal action binding
  rowDiv.querySelector('.btn-delete-row').addEventListener('click', () => {
    if (bundleLinksList.children.length <= 1) {
      alert('A collection must contain at least 1 link.');
      return;
    }
    rowDiv.remove();
  });

  bundleLinksList.appendChild(rowDiv);
}

// Show/Hide Button Loaders
function setButtonLoading(formElement, isLoading) {
  const submitBtn = formElement.querySelector('button[type="submit"]');
  if (!submitBtn) return;
  const text = submitBtn.querySelector('.btn-text');
  const spinner = submitBtn.querySelector('.btn-spinner');
  
  if (isLoading) {
    submitBtn.disabled = true;
    text.classList.add('hidden');
    spinner.classList.remove('hidden');
  } else {
    submitBtn.disabled = false;
    text.classList.remove('hidden');
    spinner.classList.add('hidden');
  }
}

// --- API ACTIONS ---

// Register User
async function handleSignup(e) {
  e.preventDefault();
  clearErrors();
  setButtonLoading(signupForm, true);

  const usernameInput = document.getElementById('signup-username').value;
  const emailInput = document.getElementById('signup-email').value;
  const passwordInput = document.getElementById('signup-password').value;

  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: usernameInput, email: emailInput, password: passwordInput })
    });

    const data = await res.json();
    if (!res.ok) {
      if (data.details && data.details.length > 0) {
        throw new Error(data.details[0].message);
      }
      throw new Error(data.error || 'Registration failed');
    }

    token = data.token;
    username = data.user.username;
    safeSetItem('token', token);
    safeSetItem('username', username);

    showDashboard();
    signupForm.reset();
  } catch (err) {
    authError.textContent = err.message;
    authError.classList.remove('hidden');
  } finally {
    setButtonLoading(signupForm, false);
  }
}

// Log In User
async function handleLogin(e) {
  e.preventDefault();
  clearErrors();
  setButtonLoading(loginForm, true);

  const emailInput = document.getElementById('login-email').value;
  const passwordInput = document.getElementById('login-password').value;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: emailInput, password: passwordInput })
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Login failed');

    token = data.token;
    username = data.user.username;
    safeSetItem('token', token);
    safeSetItem('username', username);

    showDashboard();
    loginForm.reset();
  } catch (err) {
    authError.textContent = err.message;
    authError.classList.remove('hidden');
  } finally {
    setButtonLoading(loginForm, false);
  }
}

// Log Out User
function handleLogout() {
  token = '';
  username = '';
  urlsCache = [];
  safeRemoveItem('token');
  safeRemoveItem('username');
  showAuth();
}

// Shorten Link / Collection Curation
async function handleShorten(e) {
  e.preventDefault();
  clearErrors();
  const shortenForm = document.getElementById('shorten-form');
  setButtonLoading(shortenForm, true);

  const type = linkTypeSelect.value;
  const longUrl = longUrlInput.value;
  const alias = customAliasInput.value;
  const access = accessLevelSelect.value;
  const password = linkPasswordInput.value;

  // Build collection links array if chosen
  const links = [];
  if (type === 'collection') {
    const rows = bundleLinksList.querySelectorAll('.dynamic-link-row');
    rows.forEach(row => {
      const title = row.querySelector('.bundle-link-title').value;
      const url = row.querySelector('.bundle-link-url').value;
      if (title && url) {
        links.push({ title, url });
      }
    });
  }

  const payload = {
    type,
    alias: alias ? alias.trim() : undefined,
    access,
    password: password ? password : undefined
  };

  if (type === 'single') {
    payload.longUrl = longUrl.trim();
  } else {
    payload.links = links;
  }

  try {
    const res = await fetch('/api/shorten', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401) {
        handleLogout();
        throw new Error('Session expired. Please log in again.');
      }
      if (data.details && data.details.length > 0) {
        throw new Error(data.details[0].message);
      }
      throw new Error(data.error || 'Failed to generate link curation');
    }

    // Reset Form inputs
    longUrlInput.value = '';
    customAliasInput.value = '';
    linkPasswordInput.value = '';
    accessLevelSelect.value = 'public';
    linkTypeSelect.value = 'single';
    handleTypeChange();
    handleAccessChange();

    shortenSuccess.innerHTML = `<i class="fa-regular fa-circle-check"></i> SnapLink successfully generated: <a href="${data.shortUrl}" target="_blank" class="alert-link">${data.shortUrl}</a>`;
    shortenSuccess.classList.remove('hidden');
    
    setTimeout(() => {
      shortenSuccess.classList.add('hidden');
    }, 8000);

    loadUrls();
  } catch (err) {
    shortenError.textContent = err.message;
    shortenError.classList.remove('hidden');
  } finally {
    setButtonLoading(shortenForm, false);
  }
}

// Delete Short Link
async function handleDeleteUrl(id) {
  if (!confirm('Are you sure you want to permanently delete this link curation?')) return;

  try {
    const res = await fetch(`/api/urls/${id}`, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${token}`
      }
    });

    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to delete URL');
    }

    loadUrls();
  } catch (err) {
    alert(err.message);
  }
}

// Load user URLs
async function loadUrls() {
  clearErrors();
  
  refreshIcon.classList.add('spin-active');
  setTimeout(() => refreshIcon.classList.remove('spin-active'), 800);

  linksLoading.classList.remove('hidden');
  linksEmpty.classList.add('hidden');
  linksTableWrapper.classList.add('hidden');

  try {
    const res = await fetch('/api/urls', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`
      }
    });

    if (!res.ok) {
      if (res.status === 401) {
        handleLogout();
        return;
      }
      throw new Error('Failed to load links');
    }

    const urls = await res.json();
    
    // Clicks delta tracking
    const isFirstLoad = urlsCache.length === 0;
    const clicksMap = {};
    if (!isFirstLoad) {
      urlsCache.forEach(u => clicksMap[u.code] = u.clicks);
    }
    urlsCache = urls;

    linksLoading.classList.add('hidden');

    if (urls.length === 0) {
      linksEmpty.classList.remove('hidden');
      return;
    }

    linksList.innerHTML = '';
    urls.forEach(url => {
      const formattedDate = new Date(url.createdAt).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });

      const oldClicks = clicksMap[url.code];
      const hasUpdatedClicks = oldClicks !== undefined && oldClicks !== url.clicks;
      const pulseClass = hasUpdatedClicks ? 'pulse' : '';

      // Determine visibility rule icon
      let badgeStyle = 'background-color: #111; color: #aaa;';
      let accessIcon = 'fa-solid fa-earth-americas';
      if (url.access === 'private') {
        badgeStyle = 'background-color: #261616; color: #ff6b6b;';
        accessIcon = 'fa-solid fa-lock';
      } else if (url.access === 'password') {
        badgeStyle = 'background-color: #211c12; color: #f59e0b;';
        accessIcon = 'fa-solid fa-key';
      }

      // Determine Target display
      let targetHtml;
      if (url.type === 'collection') {
        targetHtml = `
          <div class="original-url-cell">
            <span style="font-weight: 600; color: #ff6bf0;"><i class="fa-solid fa-list-check"></i> Collection Bundle</span>
            <div style="font-size: 11px; color: var(--color-text-muted); margin-top: 2px;">
              ${url.links ? url.links.length : 0} links packaged
            </div>
          </div>
        `;
      } else {
        targetHtml = `
          <div class="original-url-cell" title="${url.longUrl}">
            ${escapeHtml(url.longUrl)}
          </div>
        `;
      }

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${targetHtml}</td>
        <td class="short-url-cell">
          <a href="${url.shortUrl}" target="_blank">${escapeHtml(url.shortUrl)}</a>
          <span style="margin-left: 6px; padding: 2px 6px; font-size: 10px; border-radius: 4px; ${badgeStyle}">
            <i class="${accessIcon}" style="font-size: 9px; margin-right: 4px;"></i>${url.access.toUpperCase()}
          </span>
        </td>
        <td class="text-center">
          <span id="badge-${url.code}" class="clicks-badge ${pulseClass}">${url.clicks}</span>
        </td>
        <td>
          <span class="date-cell">${formattedDate}</span>
        </td>
        <td class="text-right">
          <div class="action-buttons">
            <button class="btn btn-outline btn-sm btn-iconCopy" data-url="${url.shortUrl}" title="Copy Link">
              <i class="fa-regular fa-copy"></i>
            </button>
            <button class="btn btn-outline btn-sm btn-iconDelete" data-id="${url._id || url.id}" title="Delete Link">
              <i class="fa-regular fa-trash-can" style="color: #ff6b6b;"></i>
            </button>
          </div>
        </td>
      `;
      linksList.appendChild(tr);

      if (hasUpdatedClicks) {
        setTimeout(() => {
          const badge = document.getElementById(`badge-${url.code}`);
          if (badge) badge.classList.remove('pulse');
        }, 1000);
      }
    });

    linksTableWrapper.classList.remove('hidden');
  } catch (err) {
    console.error(err);
    linksLoading.classList.add('hidden');
    linksEmpty.classList.remove('hidden');
  }
}

// Copy Short Link to Clipboard
function copyToClipboard(text, btnElement) {
  navigator.clipboard.writeText(text).then(() => {
    const toast = document.getElementById('toast');
    toast.classList.add('show');
    setTimeout(() => {
      toast.classList.remove('show');
    }, 2500);

    const icon = btnElement.querySelector('i');
    icon.className = 'fa-solid fa-check';
    btnElement.style.borderColor = 'var(--color-success)';
    btnElement.style.color = 'var(--color-success)';

    setTimeout(() => {
      icon.className = 'fa-regular fa-copy';
      btnElement.style.borderColor = '';
      btnElement.style.color = '';
    }, 2000);
  }).catch(err => {
    console.error('Could not copy text: ', err);
  });
}

// Helper to escape HTML to prevent XSS injection
function escapeHtml(string) {
  const map = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  };
  return string.replace(/[&<>"']/g, function(m) { return map[m]; });
}
