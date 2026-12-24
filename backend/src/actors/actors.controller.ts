import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  ActorsRepository,
  type PublicActor,
  type RestaurantMenu,
} from './actors.repository.js';

const uuidSchema = z.uuid();

@ApiTags('actors')
@ApiBearerAuth()
@Controller('api')
export class ActorsController {
  constructor(private readonly actors: ActorsRepository) {}

  @Get('me')
  @Can.Anyone()
  @ApiOperation({ summary: 'Get the currently authenticated actor' })
  @ApiResponse({ status: 200, description: 'Authenticated actor profile' })
  @ApiResponse({ status: 401, description: 'Missing or invalid bearer token' })
  getMe(@CurrentUser() user: PublicActor): PublicActor {
    return user;
  }

  @Get('restaurants/:id/menu')
  @Can.Anyone()
  @ApiOperation({ summary: 'Get available menu items for a restaurant' })
  @ApiResponse({ status: 200, description: 'Restaurant info and menu items' })
  @ApiResponse({ status: 404, description: 'Restaurant not found' })
  async getMenu(
    @Param('id', { schema: uuidSchema }) restaurantId: string,
  ): Promise<RestaurantMenu> {
    const menu = await this.actors.findRestaurantWithMenu(restaurantId);
    if (!menu) {
      throw new NotFoundException('Restaurant not found');
    }
    return menu;
  }
}
