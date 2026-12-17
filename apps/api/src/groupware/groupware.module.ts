import { Module } from '@nestjs/common';
import { BoardsService } from './boards.service.js';
import { CalendarService } from './calendar.service.js';
import { GroupwareController } from './groupware.controller.js';
import { TasksService } from './tasks.service.js';

/** 그룹웨어(P5-11·12·13): 게시판·일정·업무관리 */
@Module({
  controllers: [GroupwareController],
  providers: [BoardsService, CalendarService, TasksService],
})
export class GroupwareModule {}
