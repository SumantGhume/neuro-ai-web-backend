import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'User name is required'],
      trim: true
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      index: true
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: 6,
      select: false // Excluded from queries by default for security
    },
    company: {
      type: String,
      trim: true,
      default: ''
    },
    role: {
      type: String,
      enum: ['superadmin', 'admin', 'client', 'vendor', 'user'],
      default: 'client',
      index: true
    },
    plan: {
      type: String,
      enum: ['free', 'starter', 'growth', 'enterprise'],
      default: 'free'
    },
    monthlyQuota: {
      type: Number,
      default: 10000 // Free tier default: 10,000 credits
    },
    creditsUsedThisMonth: {
      type: Number,
      default: 0
    },
    quotaResetDate: {
      type: Date,
      default: () => {
        const d = new Date();
        d.setMonth(d.getMonth() + 1);
        return d;
      }
    },
    rateLimitOverride: {
      type: Number,
      default: null // null means use plan default
    },
    totalAmountPaid: {
      type: Number,
      default: 0
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true
    }
  },
  {
    timestamps: true,
    collection: 'users' // Standard collection name in MongoDB
  }
);

// Hash password before saving if modified
userSchema.pre('save', async function () {
  if (!this.isModified('password')) {
    return;
  }
  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Compare password method
userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// Check if user has available quota for AI inference
userSchema.methods.hasAvailableQuota = function (creditsRequired = 1) {
  return this.creditsUsedThisMonth + creditsRequired <= this.monthlyQuota;
};

// Get remaining credits in current billing cycle
userSchema.methods.getRemainingCredits = function () {
  return Math.max(0, this.monthlyQuota - this.creditsUsedThisMonth);
};

export const User = mongoose.models.User || mongoose.model('User', userSchema, 'users');
export default User;
