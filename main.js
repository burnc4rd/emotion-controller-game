const isHttpOrigin = window.location.protocol === "http:" || window.location.protocol === "https:";
const MODEL_URL = isHttpOrigin
  ? `${window.location.origin}/models`
  : `${window.location.href.replace(/[^/]*$/, "")}models`;
const video = document.getElementById("webcam");
const emotionStatus = document.getElementById("emotion-status");
const pauseButton = document.getElementById("pause-btn");
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

console.info("Emotion Dash model base URL:", MODEL_URL);

const gameState = {
  ready: false,
  gameOver: false,
  paused: false,
  score: 0,
  speed: 260,
  spawnTimer: 0,
  smashCooldown: 0,
  smashFlash: 0,
  hitFlash: 0,
  invulnerableTimer: 0,
  lives: 3,
  elapsed: 0,
  player: {
    x: 120,
    y: 0,
    width: 64,
    height: 80,
    vy: 0,
    isGrounded: false,
  },
  obstacles: [],
};

const physics = {
  groundY: canvas.height - 120,
  gravity: 2100,
  jumpVelocity: -900,
};

let currentEmotion = {
  label: "neutral",
  confidence: 0,
};
let lastEmotionAction = {
  happy: 0,
  angry: 0,
};

const starField = Array.from({ length: 45 }, () => ({
  x: Math.random(),
  y: Math.random() * 0.6,
  size: 1 + Math.random() * 1.8,
  speed: 18 + Math.random() * 22,
}));

function drawRoundedRect(context, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function updateEmotionStatusText() {
  if (gameState.gameOver) {
    emotionStatus.textContent = "Out of hearts — smile to restart or press R.";
    return;
  }

  if (gameState.paused && gameState.ready) {
    emotionStatus.textContent = "Paused — press P or click resume.";
    return;
  }

  if (currentEmotion.label === "no-face") {
    emotionStatus.textContent = "Move into view so we can see you";
    return;
  }

  if (gameState.invulnerableTimer > 0) {
    emotionStatus.textContent = "Nice recovery! Stay calm to steady the run.";
    return;
  }

  const confidencePercent = Math.round(currentEmotion.confidence * 100);
  emotionStatus.textContent = `Current emotion: ${currentEmotion.label} (${confidencePercent}%)`;
}

function updatePauseUI() {
  if (!pauseButton) {
    return;
  }
  const shouldDisable = !gameState.ready || gameState.gameOver;
  pauseButton.disabled = shouldDisable;
  pauseButton.textContent = gameState.paused ? "Resume" : "Pause";
  pauseButton.classList.toggle("is-paused", gameState.paused);
  pauseButton.setAttribute("aria-pressed", gameState.paused ? "true" : "false");
}

async function loadModels() {
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
    faceapi.nets.faceExpressionNet.loadFromUri(MODEL_URL),
  ]);
}

async function initWebcam() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: 640, height: 360 },
      audio: false,
    });
    video.srcObject = stream;
    return new Promise((resolve) => {
      video.onloadedmetadata = () => {
        video.play();
        resolve();
      };
    });
  } catch (err) {
    emotionStatus.textContent = "Camera access denied. Allow the webcam to play.";
    throw err;
  }
}

function pickDominantExpression(expressions) {
  let dominant = { label: "neutral", probability: 0 };
  for (const [label, probability] of Object.entries(expressions)) {
    if (probability > dominant.probability) {
      dominant = { label, probability };
    }
  }
  return dominant;
}

async function detectLoop() {
  if (!gameState.ready) {
    requestAnimationFrame(detectLoop);
    return;
  }

  const options = new faceapi.TinyFaceDetectorOptions({
    inputSize: 224,
    scoreThreshold: 0.55,
  });

  try {
    const result = await faceapi
      .detectSingleFace(video, options)
      .withFaceExpressions();

    if (result && result.expressions) {
      const dominant = pickDominantExpression(result.expressions);
      currentEmotion = {
        label: dominant.label,
        confidence: dominant.probability,
      };
    } else {
      currentEmotion = { label: "no-face", confidence: 0 };
    }
  } catch (err) {
    console.error("face-api detection error", err);
  }

  updateEmotionStatusText();
  setTimeout(detectLoop, 160);
}

function resetGameState() {
  gameState.gameOver = false;
  gameState.paused = false;
  gameState.score = 0;
  gameState.speed = 260;
  gameState.spawnTimer = 0;
  gameState.obstacles = [];
  gameState.smashCooldown = 0;
  gameState.smashFlash = 0;
  gameState.hitFlash = 0;
  gameState.invulnerableTimer = 0;
  gameState.lives = 3;
  gameState.elapsed = 0;
  gameState.player.y = physics.groundY - gameState.player.height;
  gameState.player.vy = 0;
  gameState.player.isGrounded = true;
  lastEmotionAction.happy = 0;
  lastEmotionAction.angry = 0;
  updatePauseUI();
}

function triggerJump(timestamp) {
  const cooldownMs = 650;
  if (timestamp - lastEmotionAction.happy < cooldownMs) {
    return;
  }

  if (gameState.player.isGrounded) {
    gameState.player.vy = physics.jumpVelocity;
    gameState.player.isGrounded = false;
    lastEmotionAction.happy = timestamp;
  }
}

function triggerSmash(timestamp) {
  const cooldownMs = 1800;
  if (timestamp - lastEmotionAction.angry < cooldownMs) {
    return;
  }

  if (gameState.obstacles.length === 0) {
    lastEmotionAction.angry = timestamp;
    return;
  }

  const smashRange = 320;
  const remaining = [];
  for (const obstacle of gameState.obstacles) {
    if (obstacle.x + obstacle.width < gameState.player.x - 30) {
      remaining.push(obstacle);
    } else if (obstacle.x - gameState.player.x <= smashRange) {
      gameState.score += 6;
    } else {
      remaining.push(obstacle);
    }
  }

  gameState.obstacles = remaining;
  gameState.smashFlash = 0.25;
  gameState.smashCooldown = 1.2;
  lastEmotionAction.angry = timestamp;
}

function handlePlayerHit() {
  if (gameState.invulnerableTimer > 0) {
    return;
  }

  gameState.lives -= 1;
  gameState.invulnerableTimer = 1.4;
  gameState.hitFlash = 0.4;
  gameState.spawnTimer = Math.max(gameState.spawnTimer, 0.85);

  if (gameState.lives <= 0) {
    gameState.gameOver = true;
    gameState.paused = false;
    updatePauseUI();
    return;
  }

  // Bounce the runner upward slightly and clear overlapping obstacles.
  gameState.player.vy = physics.jumpVelocity * 0.45;
  gameState.player.isGrounded = false;
  gameState.obstacles = gameState.obstacles.filter((obstacle) => {
    const overlapX =
      gameState.player.x - 20 < obstacle.x + obstacle.width &&
      gameState.player.x + gameState.player.width + 40 > obstacle.x;
    return !overlapX;
  });
}

function setPauseState(paused) {
  if (!gameState.ready || gameState.gameOver) {
    return;
  }
  const nextState = Boolean(paused);
  if (gameState.paused === nextState) {
    return;
  }
  gameState.paused = nextState;
  if (!nextState) {
    lastFrame = performance.now();
  }
  updatePauseUI();
  updateEmotionStatusText();
}

function togglePause() {
  setPauseState(!gameState.paused);
}

function handleEmotionActions(timestamp) {
  if (gameState.gameOver) {
    if (currentEmotion.label === "happy" && currentEmotion.confidence >= 0.6) {
      resetGameState();
      lastEmotionAction.happy = timestamp;
    }
    return;
  }

  if (gameState.paused) {
    return;
  }

  if (currentEmotion.label === "happy" && currentEmotion.confidence >= 0.55) {
    triggerJump(timestamp);
  } else if (currentEmotion.label === "angry" && currentEmotion.confidence >= 0.55) {
    triggerSmash(timestamp);
  }
}

function spawnObstacle() {
  const variant = Math.random() < 0.3 ? "hover" : "ground";
  const isHover = variant === "hover";
  const height = isHover ? 38 + Math.random() * 40 : 60 + Math.random() * 70;
  const width = isHover ? 42 + Math.random() * 36 : 50 + Math.random() * 50;
  const y = isHover
    ? physics.groundY - height - (110 + Math.random() * 60)
    : physics.groundY - height;

  const obstacle = {
    x: canvas.width + width + Math.random() * 80,
    y,
    width,
    height,
    variant,
    color: isHover ? "#5dd3ff" : "#ff5f74",
    wobbleOffset: Math.random() * Math.PI * 2,
    baseY: y,
  };
  gameState.obstacles.push(obstacle);
}

function drawBackground() {
  const skyGradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  skyGradient.addColorStop(0, "#1d2a5d");
  skyGradient.addColorStop(0.45, "#1a2150");
  skyGradient.addColorStop(1, "#0d1327");
  ctx.fillStyle = skyGradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.save();
  ctx.globalAlpha = 0.75;
  for (const star of starField) {
    const starXRaw = star.x * canvas.width - ((gameState.elapsed * star.speed) % (canvas.width + 60));
    const starX = ((starXRaw + canvas.width + 60) % (canvas.width + 60)) - 30;
    const starY = star.y * (physics.groundY - 80);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.arc(starX, starY, star.size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  const horizon = physics.groundY;
  const mountainColors = ["#223069", "#1c2957", "#161f44"];
  mountainColors.forEach((color, index) => {
    const baseHeight = horizon - (120 - index * 28);
    const layerSpeed = 12 + index * 10;
    const offset = (gameState.elapsed * layerSpeed * 40) % (canvas.width + 200);
    for (let x = -offset - 220; x < canvas.width + 220; x += 200) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, horizon);
      ctx.lineTo(x + 100, baseHeight);
      ctx.lineTo(x + 200, horizon);
      ctx.closePath();
      ctx.fill();
    }
  });

  ctx.fillStyle = "#10152f";
  ctx.fillRect(0, horizon, canvas.width, canvas.height - horizon);

  const stripeOffset = (gameState.elapsed * (gameState.speed * 0.12)) % 90;
  ctx.fillStyle = "rgba(255, 255, 255, 0.09)";
  for (let i = -1; i < canvas.width / 90 + 2; i += 1) {
    const x = i * 90 - stripeOffset;
    ctx.fillRect(x, horizon + 18, 50, 6);
  }
}

function updateGame(dt) {
  const player = gameState.player;

  if (gameState.gameOver) {
    return;
  }

  if (gameState.paused) {
    return;
  }

  gameState.elapsed += dt;
  gameState.score += dt * 12;
  gameState.speed += dt * 4.5;

  if (gameState.spawnTimer <= 0) {
    spawnObstacle();
    const nextSpawn = 1.2 - Math.min(gameState.speed / 1600, 0.55);
    gameState.spawnTimer = nextSpawn + Math.random() * 0.4;
  } else {
    gameState.spawnTimer -= dt;
  }

  if (!player.isGrounded) {
    player.vy += physics.gravity * dt;
  }

  player.y += player.vy * dt;
  if (player.y >= physics.groundY - player.height) {
    player.y = physics.groundY - player.height;
    player.vy = 0;
    player.isGrounded = true;
  }

  for (const obstacle of gameState.obstacles) {
    obstacle.x -= gameState.speed * dt;
    if (obstacle.variant === "hover") {
      obstacle.y = obstacle.baseY + Math.sin(gameState.elapsed * 3 + obstacle.wobbleOffset) * 24;
    }
  }

  gameState.obstacles = gameState.obstacles.filter((obstacle) => obstacle.x + obstacle.width > -20);

  for (const obstacle of gameState.obstacles) {
    const overlapX =
      player.x < obstacle.x + obstacle.width && player.x + player.width > obstacle.x;
    const overlapY =
      player.y < obstacle.y + obstacle.height && player.y + player.height > obstacle.y;

    if (overlapX && overlapY) {
      handlePlayerHit();
      if (gameState.gameOver) {
        break;
      }
    }
  }

  if (gameState.smashFlash > 0) {
    gameState.smashFlash -= dt;
  }
  if (gameState.smashCooldown > 0) {
    gameState.smashCooldown -= dt;
  }
  if (gameState.hitFlash > 0) {
    gameState.hitFlash -= dt;
  }
  if (gameState.invulnerableTimer > 0) {
    gameState.invulnerableTimer -= dt;
  }
}

function drawGame() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  drawBackground();

  // Draw player shadow
  ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
  ctx.beginPath();
  ctx.ellipse(
    gameState.player.x + gameState.player.width / 2,
    physics.groundY + 22,
    28,
    9,
    0,
    0,
    Math.PI * 2
  );
  ctx.fill();

  // Draw player
  ctx.save();
  if (gameState.invulnerableTimer > 0 && !gameState.gameOver) {
    const pulse = 0.5 + Math.sin(gameState.elapsed * 8) * 0.3;
    ctx.globalAlpha = 0.85 + pulse * 0.15;
    ctx.shadowColor = "rgba(108, 249, 228, 0.8)";
    ctx.shadowBlur = 18;
  }
  const runnerGradient = ctx.createLinearGradient(
    gameState.player.x,
    gameState.player.y,
    gameState.player.x,
    gameState.player.y + gameState.player.height
  );
  runnerGradient.addColorStop(0, "#ffe87d");
  runnerGradient.addColorStop(1, "#ffb14d");
  ctx.fillStyle = runnerGradient;
  drawRoundedRect(
    ctx,
    gameState.player.x,
    gameState.player.y,
    gameState.player.width,
    gameState.player.height,
    18
  );
  ctx.fill();
  ctx.restore();

  for (const obstacle of gameState.obstacles) {
    if (obstacle.variant === "hover") {
      const centerX = obstacle.x + obstacle.width / 2;
      const centerY = obstacle.y + obstacle.height / 2;
      const radiusX = obstacle.width / 2;
      const radiusY = obstacle.height / 2;
      const orbGradient = ctx.createRadialGradient(
        centerX,
        centerY,
        radiusX * 0.2,
        centerX,
        centerY,
        radiusX
      );
      orbGradient.addColorStop(0, "#b2f5ff");
      orbGradient.addColorStop(1, obstacle.color);
      ctx.fillStyle = orbGradient;
      ctx.beginPath();
      ctx.ellipse(centerX, centerY, radiusX, radiusY, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
      ctx.beginPath();
      ctx.ellipse(centerX - radiusX * 0.2, centerY - radiusY * 0.3, radiusX * 0.35, radiusY * 0.28, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const blockGradient = ctx.createLinearGradient(
        obstacle.x,
        obstacle.y,
        obstacle.x,
        obstacle.y + obstacle.height
      );
      blockGradient.addColorStop(0, "#ff8891");
      blockGradient.addColorStop(1, obstacle.color);
      ctx.fillStyle = blockGradient;
      drawRoundedRect(ctx, obstacle.x, obstacle.y, obstacle.width, obstacle.height, 16);
      ctx.fill();
      ctx.fillStyle = "rgba(255, 255, 255, 0.18)";
      drawRoundedRect(ctx, obstacle.x + 6, obstacle.y + 6, obstacle.width - 12, obstacle.height - 12, 12);
      ctx.fill();
    }
  }

  if (gameState.smashFlash > 0) {
    ctx.fillStyle = `rgba(255, 110, 90, ${gameState.smashFlash * 1.2})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  if (gameState.hitFlash > 0) {
    ctx.fillStyle = `rgba(255, 82, 110, ${gameState.hitFlash * 1.5})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  ctx.fillStyle = "#f7f9ff";
  ctx.font = "28px 'Segoe UI', sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(`Score: ${Math.floor(gameState.score)}`, 24, 46);

  ctx.font = "18px 'Segoe UI', sans-serif";
  ctx.fillText(`Emotion: ${currentEmotion.label}`, 24, 76);

  const livesXStart = canvas.width - 30;
  for (let i = 0; i < 3; i += 1) {
    const x = livesXStart - i * 32;
    ctx.fillStyle = i < gameState.lives ? "#ff7698" : "rgba(255, 255, 255, 0.25)";
    ctx.beginPath();
    ctx.moveTo(x, 40);
    ctx.bezierCurveTo(x - 10, 28, x - 28, 32, x - 28, 52);
    ctx.bezierCurveTo(x - 28, 68, x - 12, 78, x, 88);
    ctx.bezierCurveTo(x + 12, 78, x + 28, 68, x + 28, 52);
    ctx.bezierCurveTo(x + 28, 32, x + 10, 28, x, 40);
    ctx.closePath();
    ctx.fill();
  }

  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(80, 104, 24, 0, Math.PI * 2);
  ctx.stroke();

  if (gameState.smashCooldown > 0) {
    const cooldownRatio = Math.min(Math.max(gameState.smashCooldown, 0) / 1.2, 1);
    ctx.strokeStyle = "rgba(255, 153, 120, 0.6)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(80, 104, 24, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - cooldownRatio));
    ctx.stroke();
  }

  ctx.font = "16px 'Segoe UI', sans-serif";
  ctx.fillStyle = "#ffd7b0";
  ctx.fillText("Smash", 56, 140);

  if (gameState.paused && !gameState.gameOver) {
    ctx.fillStyle = "rgba(7, 10, 24, 0.58)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = "#fefefe";
    ctx.font = "48px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Paused", canvas.width / 2, canvas.height / 2 - 30);

    ctx.font = "22px 'Segoe UI', sans-serif";
    ctx.fillText("Press P or click resume when you're ready.", canvas.width / 2, canvas.height / 2 + 12);

    ctx.textAlign = "start";
  }

  if (gameState.gameOver) {
    ctx.fillStyle = "rgba(7, 10, 24, 0.75)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = "#fefefe";
    ctx.font = "54px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Game Over", canvas.width / 2, canvas.height / 2 - 40);

    ctx.font = "22px 'Segoe UI', sans-serif";
    ctx.fillText("Smile to jump back in or press R", canvas.width / 2, canvas.height / 2 + 6);
    ctx.fillText("Anger blasts obstacles. Stay calm to recover!", canvas.width / 2, canvas.height / 2 + 44);

    ctx.textAlign = "start";
  }
}

let lastFrame = performance.now();
function gameLoop(timestamp) {
  const dt = Math.min((timestamp - lastFrame) / 1000, 0.05);
  lastFrame = timestamp;

  handleEmotionActions(timestamp);
  updateGame(dt);
  drawGame();

  requestAnimationFrame(gameLoop);
}

function setupKeyboardFallback() {
  window.addEventListener("keydown", (event) => {
    if (event.code === "Space" && !gameState.paused) {
      triggerJump(performance.now());
    }
    if (event.key.toLowerCase() === "r") {
      resetGameState();
    }
    if (event.key.toLowerCase() === "p") {
      togglePause();
    }
  });

  canvas.addEventListener("click", () => {
    if (gameState.gameOver) {
      resetGameState();
    } else if (gameState.paused) {
      togglePause();
    } else {
      triggerJump(performance.now());
    }
  });

  if (pauseButton) {
    pauseButton.addEventListener("click", () => {
      togglePause();
    });
  }
}

async function setup() {
  try {
    updatePauseUI();
    if (!isHttpOrigin) {
      emotionStatus.textContent = "Open the game via http://localhost:8000/ to enable emotion detection.";
      updatePauseUI();
      return;
    }
    emotionStatus.textContent = "Starting camera…";
    await initWebcam();
    emotionStatus.textContent = "Loading expression models…";
    await loadModels();
    resetGameState();
    gameState.ready = true;
    emotionStatus.textContent = "Stay neutral to run. Smile to jump!";
    updatePauseUI();
    detectLoop();
    requestAnimationFrame(gameLoop);
    setupKeyboardFallback();
  } catch (err) {
    console.error("Setup failed", err);
    emotionStatus.textContent = "Setup failed — check console for details.";
  }
}

setup();
