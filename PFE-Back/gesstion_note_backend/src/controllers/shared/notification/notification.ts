import { Response } from 'express';
import { SuccessResponse } from '@core/ApiResponse';
import expressAsyncHandler from 'express-async-handler';
import { AuthRequest } from '@auth/authentication';
import Notification from '@database/models/Notification';
import { NotFoundError } from '@core/ApiError';
import User from '@database/models/User';
import socketServer from '@socket/index';

/**
 * Get notifications for the authenticated user
 */
export const getNotifications = expressAsyncHandler(async (req: AuthRequest, res: Response) => {
  const { page = 1, limit = 10 } = req.query;
  const options = {
    page: parseInt(page as string),
    limit: parseInt(limit as string),
  };
  
  const user = req?.user;
  if (!user?.id) {
    new SuccessResponse('No authenticated user found.', {
      unread_count: 0,
      notifications: { docs: [], totalDocs: 0, totalPages: 0, page: 1 },
    }).send(res);
    return;
  }

  const findNotificationsQuery = Notification.find({ target: user.id })
    .populate('source', 'name surname')
    .sort({ createdAt: -1 });
  
  const paginatedNotifications = await Notification.paginate(findNotificationsQuery, options);
  const totalUnreadNotifications = await Notification.countDocuments({ target: user.id, read: false });
  
  new SuccessResponse('Notifications have been retrieved successfully.', {
    unread_count: totalUnreadNotifications,
    notifications: paginatedNotifications,
    userId: user.id,
  }).send(res);
});

/**
 * Mark a specific notification as read
 */
export const markNotificationAsRead = expressAsyncHandler(async (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req?.user;
  
  if (!user?.id) {
    throw new NotFoundError('User not authenticated.');
  }

  const notification = await Notification.findOne({ _id: id, target: user.id });
  if (!notification) {
    throw new NotFoundError('Notification not found.');
  }
  
  notification.read = true;
  await notification.save();
  
  // Emit to the target user only
  if (socketServer) {
    socketServer.to(`user_${user.id}`).emit('notification_read', { 
      notificationId: id,
      userId: user.id
    });
  }
  
  new SuccessResponse('Notification marked as read successfully.', notification).send(res);
});

/**
 * Mark all notifications for the authenticated user as read
 */
export const markAllNotificationsAsRead = expressAsyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req?.user;
  
  if (!user?.id) {
    throw new NotFoundError('User not authenticated.');
  }

  await Notification.updateMany({ target: user.id }, { $set: { read: true } });
  
  // Inform only this user via socket
  if (socketServer) {
    socketServer.to(`user_${user.id}`).emit('notifications_read_all', { userId: user.id });
  }
  
  new SuccessResponse('All notifications marked as read successfully.').send(res);
});

/**
 * Create a new notification
 */
export const createNotification = expressAsyncHandler(async (req: AuthRequest, res: Response) => {
  const { target, message, path } = req.body;
  const user = req?.user;
  
  if (!user?.id) {
    throw new NotFoundError('User not authenticated.');
  }

  const targetExists = await User.exists({ _id: target });
  if (!targetExists) {
    throw new NotFoundError('Invalid target user ID.');
  }
  
  const newNotification = new Notification({
    source: user.id,
    target,
    message,
    path,
    read: false,
    createdAt: new Date()
  });
  
  await newNotification.save();
  await newNotification.populate('source', 'name surname');
  
  // Send notification to the target user only
  if (socketServer) {
    socketServer.to(`user_${target}`).emit('notification', {
      ...newNotification.toObject(),
      targetUserId: target
    });
  }
  
  new SuccessResponse('Notification created successfully.').send(res);
});

/**
 * Delete notifications for a user (useful for cleanup or testing)
 */
export const deleteAllNotifications = expressAsyncHandler(async (req: AuthRequest, res: Response) => {
  const user = req?.user;
  
  if (!user?.id) {
    throw new NotFoundError('User not authenticated.');
  }

  await Notification.deleteMany({ target: user.id });
  
  // Inform only this user's socket clients
  if (socketServer) {
    socketServer.to(`user_${user.id}`).emit('notifications_cleared', { userId: user.id });
  }
  
  new SuccessResponse('All notifications deleted successfully.').send(res);
});