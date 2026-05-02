const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');
const { Expo } = require('expo-server-sdk');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || '/data/data.json';

// Middleware
app.use(cors());
app.use(express.json());

// Request logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

// Initialize Expo push notification client
const expo = new Expo();

// Initialize database
function initDB() {
  const defaultData = {
    users: [],
    courtAvailability: [],
    lastCheck: null
  };
  
  try {
    if (!fs.existsSync(DB_PATH)) {
      fs.writeFileSync(DB_PATH, JSON.stringify(defaultData, null, 2));
    }
  } catch (error) {
    console.log('Using in-memory storage');
    global.dbData = defaultData;
  }
}

function readDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  } catch (error) {
    return global.dbData || { users: [], courtAvailability: [], lastCheck: null };
  }
}

function writeDB(data) {
  try {
    fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
  } catch (error) {
    global.dbData = data;
  }
}

// Mock function to check tennis court availability
// In a real implementation, this would scrape the SF Parks website
function checkCourtAvailability() {
  const courts = ['Court 1', 'Court 2', 'Court 3', 'Court 4'];
  const timeSlots = ['8:00 AM', '10:00 AM', '12:00 PM', '2:00 PM', '4:00 PM', '6:00 PM'];
  const weekendDates = getUpcomingWeekends();
  
  const availability = [];
  
  weekendDates.forEach(date => {
    courts.forEach(court => {
      timeSlots.forEach(time => {
        // Simulate random availability (20% chance of being available)
        const isAvailable = Math.random() < 0.2;
        availability.push({
          id: `${court}-${date}-${time}`,
          court,
          date,
          time,
          available: isAvailable
        });
      });
    });
  });
  
  return availability;
}

function getUpcomingWeekends() {
  const dates = [];
  const today = new Date();
  
  for (let i = 0; i < 14; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    const dayOfWeek = date.getDay();
    
    if (dayOfWeek === 0 || dayOfWeek === 6) { // Sunday or Saturday
      dates.push(date.toLocaleDateString());
    }
  }
  
  return dates;
}

async function sendPushNotifications(newAvailableSlots) {
  const db = readDB();
  const messages = [];
  
  db.users.forEach(user => {
    if (user.pushToken && user.notificationsEnabled && Expo.isExpoPushToken(user.pushToken)) {
      newAvailableSlots.forEach(slot => {
        messages.push({
          to: user.pushToken,
          sound: 'default',
          title: '🎾 Tennis Court Available!',
          body: `${slot.court} at ${slot.time} on ${slot.date} is now available at Alice Marble Park!`,
          data: { slot }
        });
      });
    }
  });
  
  if (messages.length > 0) {
    try {
      const chunks = expo.chunkPushNotifications(messages);
      for (const chunk of chunks) {
        await expo.sendPushNotificationsAsync(chunk);
      }
      console.log(`Sent ${messages.length} push notifications`);
    } catch (error) {
      console.error('Error sending push notifications:', error);
    }
  }
}

// API Routes
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'Tennis Court Bot API', timestamp: new Date().toISOString() });
});

app.get('/api/availability', (req, res) => {
  const db = readDB();
  res.json({
    availability: db.courtAvailability,
    lastCheck: db.lastCheck
  });
});

app.post('/api/register-user', (req, res) => {
  const { pushToken, userId } = req.body;
  
  if (!pushToken || !userId) {
    return res.status(400).json({ error: 'pushToken and userId are required' });
  }
  
  const db = readDB();
  
  // Remove existing user if exists
  db.users = db.users.filter(user => user.userId !== userId);
  
  // Add new user
  db.users.push({
    userId,
    pushToken,
    notificationsEnabled: true,
    registeredAt: new Date().toISOString()
  });
  
  writeDB(db);
  res.json({ success: true, message: 'User registered for notifications' });
});

app.post('/api/update-notification-settings', (req, res) => {
  const { userId, notificationsEnabled } = req.body;
  
  if (!userId || typeof notificationsEnabled !== 'boolean') {
    return res.status(400).json({ error: 'userId and notificationsEnabled are required' });
  }
  
  const db = readDB();
  const userIndex = db.users.findIndex(user => user.userId === userId);
  
  if (userIndex === -1) {
    return res.status(404).json({ error: 'User not found' });
  }
  
  db.users[userIndex].notificationsEnabled = notificationsEnabled;
  writeDB(db);
  
  res.json({ success: true, message: 'Notification settings updated' });
});

app.get('/api/user/:userId/settings', (req, res) => {
  const { userId } = req.params;
  const db = readDB();
  
  const user = db.users.find(user => user.userId === userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  
  res.json({
    userId: user.userId,
    notificationsEnabled: user.notificationsEnabled,
    registeredAt: user.registeredAt
  });
});

app.post('/api/check-now', async (req, res) => {
  try {
    console.log('Manual availability check triggered');
    
    const db = readDB();
    const previousAvailability = db.courtAvailability || [];
    const newAvailability = checkCourtAvailability();
    
    // Find newly available slots
    const newAvailableSlots = newAvailability.filter(slot => {
      if (!slot.available) return false;
      const previousSlot = previousAvailability.find(prev => prev.id === slot.id);
      return !previousSlot || !previousSlot.available;
    });
    
    db.courtAvailability = newAvailability;
    db.lastCheck = new Date().toISOString();
    writeDB(db);
    
    if (newAvailableSlots.length > 0) {
      await sendPushNotifications(newAvailableSlots);
    }
    
    res.json({
      success: true,
      availableSlots: newAvailability.filter(slot => slot.available).length,
      newSlots: newAvailableSlots.length,
      lastCheck: db.lastCheck
    });
  } catch (error) {
    console.error('Error checking availability:', error);
    res.status(500).json({ error: 'Failed to check availability' });
  }
});

// Initialize database
initDB();

// Schedule automatic checks every 10 minutes
cron.schedule('*/10 * * * *', async () => {
  try {
    console.log('Running scheduled availability check...');
    
    const db = readDB();
    const previousAvailability = db.courtAvailability || [];
    const newAvailability = checkCourtAvailability();
    
    // Find newly available slots
    const newAvailableSlots = newAvailability.filter(slot => {
      if (!slot.available) return false;
      const previousSlot = previousAvailability.find(prev => prev.id === slot.id);
      return !previousSlot || !previousSlot.available;
    });
    
    db.courtAvailability = newAvailability;
    db.lastCheck = new Date().toISOString();
    writeDB(db);
    
    if (newAvailableSlots.length > 0) {
      console.log(`Found ${newAvailableSlots.length} new available slots`);
      await sendPushNotifications(newAvailableSlots);
    }
  } catch (error) {
    console.error('Error in scheduled check:', error);
  }
});

app.listen(PORT, () => {
  console.log(`Tennis Court Bot API running on port ${PORT}`);
});