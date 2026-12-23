import { Injectable } from '@nestjs/common';
import type { CommentStatus } from '@octopus/shared';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';

/** Avisa a tela (evento `comment.updated`) de que um comentário chegou ou mudou de situação. Nunca lança. */
@Injectable()
export class CommentsNotifierService {
  constructor(private readonly bus: RealtimeBus) {}

  async updated(workspaceId: string, commentId: string, status: CommentStatus): Promise<void> {
    await this.bus.publish({
      type: 'comment.updated',
      workspaceId,
      at: new Date().toISOString(),
      commentId,
      status,
    });
  }
}
